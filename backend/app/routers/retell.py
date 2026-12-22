from datetime import datetime, timedelta, timezone
from decimal import Decimal
import uuid
import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.orm import Session, selectinload

from app.core.audit import record_audit_event
from app.core.config import ALLOWED_NON_CONTROLLED_CONDITIONS, settings
from app.core.database import get_db
from app.core.deps import get_current_user, require_roles
from app.models.clinical import Appointment, AsyncConsultMessage, PaymentTransaction, RetellCallLog
from app.models.user import DoctorProfile, PatientProfile, User
from app.services.fhir_video_service import build_video_room_url
from app.services.gemini_service import _call_gemini_json
from app.services.red_flag_gate import evaluate_red_flags

router = APIRouter(prefix="/retell", tags=["Clinic Voice Reception & Retell AI"])

CLINIC_GREETING = (
    "Hello! Thank you for calling US Telemedicine Clinic. "
    "I am Clara, your clinic reception assistant. "
    "Which doctor, date, and time would you like to book, and what is the reason for your visit?"
)

TZ_OFFSETS = {
    "America/New_York": -5,
    "America/Chicago": -6,
    "America/Denver": -7,
    "America/Los_Angeles": -8,
    "America/Anchorage": -9,
    "Pacific/Honolulu": -10,
}


class RetellWebCallStart(BaseModel):
    state_code: str | None = None
    doctor_id: str | None = None
    requested_specialty: str | None = None


class VoiceTurnRequest(BaseModel):
    spoken_text: str = Field(min_length=1, max_length=1000)
    patient_state: str | None = None
    patient_timezone: str = "America/Chicago"
    history: list[dict] = Field(default_factory=list)


class RetellCallCompleteRequest(BaseModel):
    patient_state: str | None = None
    requested_specialty: str | None = None
    requested_condition: str | None = None
    preferred_time_note: str | None = None
    patient_notes: str = ""
    transcript: str = ""
    duration_seconds: int = Field(default=45, ge=1, le=3600)


class RetellToolCheckRequest(BaseModel):
    state_code: str = "TX"
    doctor_name: str | None = None


class RetellToolBookRequest(BaseModel):
    patient_email: str | None = None
    patient_name: str = "Elena Martinez"
    state_code: str = "TX"
    doctor_name: str | None = None
    date_str: str | None = None   # YYYY-MM-DD
    time_str: str | None = None   # HH:MM (24h)
    condition_category: str = "Cold & Flu"
    chief_complaint: str = "Booked via clinic voice reception"
    patient_timezone: str = "America/Chicago"
    visit_type: str = "live_video"


def _has_live_retell() -> bool:
    return bool(settings.RETELL_API_KEY and settings.RETELL_AGENT_ID)


def _calc_cost_usd(duration_seconds: int) -> Decimal:
    return Decimal(str(round(max(0.05, (max(1, duration_seconds) / 60.0) * 0.12), 4)))


def _parse_local_slot_to_utc(date_str: str | None, time_str: str | None, tz_name: str) -> datetime:
    offset_hrs = TZ_OFFSETS.get(tz_name, -6)
    local_tz = timezone(timedelta(hours=offset_hrs))
    now_local = datetime.now(local_tz)
    try:
        if date_str:
            y, m, d = [int(x) for x in date_str.strip()[:10].split("-")]
        else:
            tomorrow = now_local + timedelta(days=1)
            y, m, d = tomorrow.year, tomorrow.month, tomorrow.day
        if time_str and ":" in time_str:
            parts = time_str.strip().split(":")
            hh, mm = int(parts[0]), int(parts[1][:2])
        else:
            hh, mm = 14, 0
        dt_local = datetime(y, m, d, max(0, min(23, hh)), max(0, min(59, mm)), tzinfo=local_tz)
        if dt_local < now_local - timedelta(minutes=5):
            dt_local = dt_local + timedelta(days=1)
        return dt_local.astimezone(timezone.utc)
    except Exception:
        return (datetime.now(timezone.utc) + timedelta(hours=2)).replace(minute=0, second=0, microsecond=0)


def _find_licensed_doctors(db: Session, state_code: str) -> list[DoctorProfile]:
    st = (state_code or "TX").upper()[:2]
    docs = db.execute(
        select(DoctorProfile)
        .options(selectinload(DoctorProfile.user), selectinload(DoctorProfile.state_licenses))
        .where(DoctorProfile.kyc_status == "approved")
    ).scalars().all()
    matched = [
        d for d in docs
        if any(l.state_code == st and l.verification_status == "approved" for l in d.state_licenses)
    ]
    return matched or docs


def _match_doctor(docs: list[DoctorProfile], doctor_name: str | None) -> DoctorProfile | None:
    if not docs:
        return None
    if doctor_name:
        low = doctor_name.lower()
        for d in docs:
            full = (d.user.full_name if d.user else "").lower()
            spec = (d.specialty or "").lower()
            if any(tok in full for tok in low.split() if len(tok) > 2) or (low in spec):
                return d
    return docs[0]


def _normalize_condition(cond: str | None) -> str:
    if not cond:
        return ALLOWED_NON_CONTROLLED_CONDITIONS[0]
    low = cond.lower()
    for c in ALLOWED_NON_CONTROLLED_CONDITIONS:
        if c.lower() == low or any(w in low for w in c.lower().replace("&", "").split() if len(w) > 3):
            return c
    if "fever" in low or "cough" in low or "throat" in low or "sore" in low:
        return "Cold & Flu"
    if "rash" in low or "skin" in low or "itch" in low:
        return "Skin Rashes & Dermatology"
    if "sinus" in low or "allerg" in low:
        return "Allergies & Sinus"
    if "uti" in low or "urin" in low:
        return "Urinary Tract Infection (UTI)"
    return ALLOWED_NON_CONTROLLED_CONDITIONS[0]


def _book_voice_appointment(
    db: Session,
    *,
    pat: PatientProfile,
    doc: DoctorProfile,
    state_code: str,
    tz_name: str,
    start_utc: datetime,
    condition_category: str,
    chief_complaint: str,
    visit_type: str = "live_video",
    log: RetellCallLog | None = None,
) -> Appointment:
    vtype = "async_express" if "async" in (visit_type or "").lower() else "live_video"
    # Avoid slot collision by shifting +30m if taken
    slot = start_utc
    for _ in range(8):
        conflict = db.execute(
            select(Appointment).where(
                Appointment.doctor_id == doc.id,
                Appointment.status.in_(["scheduled", "waiting", "in_progress"]),
                Appointment.scheduled_start_utc == slot,
            )
        ).scalar_one_or_none()
        if not conflict:
            break
        slot = slot + timedelta(minutes=30)

    charge_usd = doc.live_video_fee_usd if vtype == "live_video" else doc.async_express_fee_usd
    appt_id = str(uuid.uuid4())
    appt = Appointment(
        id=appt_id,
        patient_id=pat.id,
        doctor_id=doc.id,
        visit_type=vtype,
        status="scheduled",
        patient_physical_state=state_code.upper()[:2],
        patient_timezone=tz_name or "America/Chicago",
        scheduled_start_utc=slot,
        scheduled_end_utc=slot + timedelta(minutes=30),
        condition_category=_normalize_condition(condition_category),
        chief_complaint=f"[Booked via Voice Reception] {chief_complaint.strip()}",
        preferred_language="English",
        ai_previsit_brief_en=None,
        video_room_url=build_video_room_url(appt_id) if vtype == "live_video" else None,
        payment_method="stripe_card",
        payment_status="paid",
        amount_paid_usd=charge_usd,
    )
    db.add(appt)
    db.add(
        AsyncConsultMessage(
            appointment_id=appt_id,
            sender_role="patient",
            original_language="English",
            original_text=f"Booked via Clinic Voice Reception: {chief_complaint.strip()}",
            translated_en_text=chief_complaint.strip(),
            ai_disclosure_badge=None,
        )
    )
    commission = (charge_usd * Decimal(str(settings.PLATFORM_COMMISSION_RATE))).quantize(Decimal("0.01"))
    payout = (charge_usd - commission).quantize(Decimal("0.01"))
    db.add(
        PaymentTransaction(
            appointment_id=appt_id,
            patient_id=pat.id,
            doctor_id=doc.id,
            payment_method="stripe_card",
            gross_amount_usd=charge_usd,
            platform_commission_usd=commission,
            doctor_payout_usd=payout,
            status="paid",
            stripe_payment_intent_id=f"pi_voice_{uuid.uuid4().hex[:12]}",
            insurance_claim_eligible=True,
        )
    )
    if log:
        log.appointment_id = appt_id
        log.doctor_id = doc.id
        log.requested_specialty = doc.specialty
        log.requested_condition = appt.condition_category
        log.preferred_time_note = slot.strftime("%Y-%m-%d %H:%M UTC")
    db.commit()
    db.refresh(appt)
    return appt


def _serialize_call(c: RetellCallLog) -> dict:
    return {
        "id": c.id,
        "retell_call_id": c.retell_call_id,
        "patient_id": c.patient_id,
        "doctor_id": c.doctor_id,
        "appointment_id": c.appointment_id,
        "call_type": c.call_type,
        "status": c.status,
        "caller_name": c.caller_name,
        "caller_phone": c.caller_phone,
        "patient_state": c.patient_state,
        "requested_specialty": c.requested_specialty,
        "requested_condition": c.requested_condition,
        "preferred_time_note": c.preferred_time_note,
        "call_summary": c.call_summary,
        "transcript": c.transcript,
        "extracted_data": c.extracted_data or {},
        "duration_seconds": c.duration_seconds,
        "cost_usd": float(getattr(c, "cost_usd", Decimal("0.0000")) or 0),
        "reviewed_by_doctor": c.reviewed_by_doctor,
        "reviewed_at": c.reviewed_at.isoformat() if c.reviewed_at else None,
        "created_at": c.created_at.isoformat(),
    }


@router.get("/config")
def get_retell_config():
    live = _has_live_retell()
    return {
        "configured": live,
        "mode": "live" if live else "voice_reception",
        "clinic_name": "US Telemedicine Clinic",
        "assistant_name": "Clara",
        "greeting": CLINIC_GREETING,
    }


@router.post("/web-call", status_code=201)
def start_retell_web_call(
    payload: RetellWebCallStart,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    pat = db.execute(select(PatientProfile).where(PatientProfile.user_id == current_user.id)).scalar_one_or_none()
    state_code = (payload.state_code or (pat.home_state if pat else "TX") or "TX").upper()[:2]

    retell_call_id = f"call_{uuid.uuid4().hex[:14]}"
    access_token = None
    mode = "voice_reception"

    if _has_live_retell():
        try:
            resp = httpx.post(
                "https://api.retellai.com/v2/create-web-call",
                headers={
                    "Authorization": f"Bearer {settings.RETELL_API_KEY}",
                    "Content-Type": "application/json",
                },
                json={
                    "agent_id": settings.RETELL_AGENT_ID,
                    "metadata": {
                        "patient_id": pat.id if pat else "",
                        "caller_name": current_user.full_name,
                        "patient_state": state_code,
                        "doctor_id": payload.doctor_id or "",
                    },
                },
                timeout=10.0,
            )
            if resp.status_code in (200, 201):
                body = resp.json()
                retell_call_id = body.get("call_id", retell_call_id)
                access_token = body.get("access_token")
                mode = "live"
        except Exception:
            mode = "voice_reception"

    log = RetellCallLog(
        retell_call_id=retell_call_id,
        patient_id=pat.id if pat else None,
        doctor_id=payload.doctor_id or None,
        call_type="web_call",
        status="in_progress",
        caller_name=current_user.full_name,
        caller_phone=current_user.phone_us or "+1-512-555-0192",
        patient_state=state_code,
        requested_specialty=payload.requested_specialty,
        call_summary="Voice reception call started with Clara.",
        transcript=f"Clara (Clinic Reception): {CLINIC_GREETING}",
        extracted_data={"source": "voice_reception", "mode": mode},
        cost_usd=Decimal("0.0500"),
    )
    db.add(log)
    db.commit()
    db.refresh(log)

    record_audit_event(
        db,
        action="VOICE_RECEPTION_CALL_STARTED",
        resource_type="retell_call_log",
        resource_id=log.id,
        actor_user_id=current_user.id,
        actor_role=current_user.role,
        ip_address=request.client.host if request.client else None,
        details={"call_id": retell_call_id, "mode": mode, "state": state_code},
    )
    return {
        "log_id": log.id,
        "call_id": retell_call_id,
        "mode": mode,
        "access_token": access_token,
        "greeting": CLINIC_GREETING,
    }


@router.post("/calls/{log_id}/turn")
def handle_voice_reception_turn(
    log_id: str,
    payload: VoiceTurnRequest,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Conversational turn for Clara: understands patient speech via Gemini and auto-books a real Appointment when ready."""
    log = db.get(RetellCallLog, log_id)
    if not log:
        raise HTTPException(status_code=404, detail="Call session not found.")

    rf = evaluate_red_flags(payload.spoken_text)
    if rf.get("triggered"):
        log.status = "emergency_flagged"
        log.call_summary = f"EMERGENCY RED FLAG ({rf.get('severity')}): Patient directed to call 911/988."
        db.commit()
        raise HTTPException(status_code=422, detail={"error_type": "RED_FLAG_EMERGENCY", "red_flag": rf})

    pat = db.execute(select(PatientProfile).where(PatientProfile.user_id == current_user.id)).scalar_one_or_none()
    state_code = (payload.patient_state or log.patient_state or (pat.home_state if pat else "TX") or "TX").upper()[:2]
    docs = _find_licensed_doctors(db, state_code)
    doc_list_str = ", ".join([f"{d.user.full_name} ({d.specialty})" for d in docs if d.user])

    offset_hrs = TZ_OFFSETS.get(payload.patient_timezone, -6)
    now_local = datetime.now(timezone(timedelta(hours=offset_hrs)))
    hist_lines = [f"{m.get('speaker', 'User')}: {m.get('text', '')}" for m in (payload.history or [])[-8:]]
    hist_lines.append(f"Patient: {payload.spoken_text}")
    convo = "\n".join(hist_lines)

    prompt = (
        "You are Clara, a warm, concise voice receptionist for US Telemedicine Clinic (never say Retell AI or Gemini).\n"
        f"Current local date & time for patient ({payload.patient_timezone}): {now_local.strftime('%A, %Y-%m-%d %H:%M')}.\n"
        f"Patient state: {state_code}. Available licensed doctors: {doc_list_str}.\n"
        f"Allowed conditions: {', '.join(ALLOWED_NON_CONTROLLED_CONDITIONS)}.\n"
        "Conversation so far:\n" + convo + "\n\n"
        "Your job: collect (1) preferred doctor (or pick the best matching available doctor if patient doesn't specify one), "
        "(2) desired date and time, and (3) reason/symptoms for the visit. "
        "Keep spoken reply under 2 short sentences.\n"
        "Set ready_to_book=true as soon as you have a date/time (or 'today'/'tomorrow'/'next available') AND a reason/symptom (or the patient asks you to confirm/book it).\n"
        "Return STRICT JSON with exact keys:\n"
        '{"reply": "spoken response", "doctor_name": "exact doctor name from list or empty", '
        '"date_str": "YYYY-MM-DD or empty", "time_str": "HH:MM in 24h or empty", '
        '"condition_category": "one of allowed conditions", "chief_complaint": "short patient reason", '
        '"visit_type": "live_video or async_express", "ready_to_book": true or false}'
    )

    ai = _call_gemini_json(prompt) or {}
    reply = (ai.get("reply") or "").strip()
    ready = bool(ai.get("ready_to_book")) and not log.appointment_id
    booked_info = None

    if not reply:
        # Clean deterministic fallback if Gemini returned empty
        if any(w in payload.spoken_text.lower() for w in ("book", "confirm", "schedule", "tomorrow", "today", "pm", "am", "slot")):
            ready = not bool(log.appointment_id)
            reply = "Thank you! I am scheduling your appointment right now."
        else:
            reply = f"I can book you with {docs[0].user.full_name if docs and docs[0].user else 'our clinic doctor'} in {state_code}. What day, time, and symptoms should I put on your appointment?"

    if ready and pat and docs:
        chosen_doc = _match_doctor(docs, ai.get("doctor_name"))
        if chosen_doc:
            start_utc = _parse_local_slot_to_utc(ai.get("date_str"), ai.get("time_str"), payload.patient_timezone)
            complaint = (ai.get("chief_complaint") or payload.spoken_text).strip()
            cond = _normalize_condition(ai.get("condition_category") or complaint)
            appt = _book_voice_appointment(
                db,
                pat=pat,
                doc=chosen_doc,
                state_code=state_code,
                tz_name=payload.patient_timezone,
                start_utc=start_utc,
                condition_category=cond,
                chief_complaint=complaint,
                visit_type=ai.get("visit_type") or "live_video",
                log=log,
            )
            local_dt = appt.scheduled_start_utc.astimezone(timezone(timedelta(hours=offset_hrs)))
            nice_time = local_dt.strftime("%a, %b %d at %I:%M %p")
            doc_name = chosen_doc.user.full_name if chosen_doc.user else "your doctor"
            reply = f"All set! Your appointment with {doc_name} is confirmed for {nice_time} for {appt.condition_category}. You and the doctor can see it in Appointments now."
            booked_info = {
                "appointment_id": appt.id,
                "doctor_name": doc_name,
                "condition_category": appt.condition_category,
                "scheduled_label": nice_time,
                "visit_type": appt.visit_type,
            }
            record_audit_event(
                db,
                action="VOICE_RECEPTION_APPOINTMENT_BOOKED",
                resource_type="appointment",
                resource_id=appt.id,
                actor_user_id=current_user.id,
                actor_role=current_user.role,
                ip_address=request.client.host if request.client else None,
                details={"doctor": doc_name, "scheduled": nice_time, "condition": appt.condition_category},
            )

    # Persist running transcript on call log
    updated_transcript = (log.transcript or "").rstrip()
    updated_transcript += f"\nPatient ({log.caller_name}): {payload.spoken_text}\nClara (Clinic Reception): {reply}"
    log.transcript = updated_transcript
    if ai.get("condition_category"):
        log.requested_condition = _normalize_condition(ai.get("condition_category"))
    if booked_info:
        log.call_summary = (
            f"Booked appointment ({booked_info['scheduled_label']}) with {booked_info['doctor_name']} "
            f"for {booked_info['condition_category']} in {state_code}."
        )
    db.commit()

    return {
        "reply": reply,
        "booked": bool(booked_info),
        "appointment": booked_info,
    }


@router.post("/calls/{log_id}/complete")
def complete_retell_call(
    log_id: str,
    payload: RetellCallCompleteRequest,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    log = db.get(RetellCallLog, log_id)
    if not log:
        raise HTTPException(status_code=404, detail="Call log not found.")

    # Pull authoritative transcript, duration, summary, and Retell call_cost when live
    if _has_live_retell() and log.retell_call_id and not log.retell_call_id.startswith("call_"):
        try:
            r = httpx.get(
                f"https://api.retellai.com/v2/get-call/{log.retell_call_id}",
                headers={"Authorization": f"Bearer {settings.RETELL_API_KEY}"},
                timeout=8.0,
            )
            if r.status_code == 200:
                cobj = r.json()
                if cobj.get("transcript"):
                    log.transcript = cobj["transcript"]
                if cobj.get("duration_ms"):
                    log.duration_seconds = max(1, int(cobj["duration_ms"]) // 1000)
                cc = cobj.get("call_cost") or {}
                if cc.get("combined_cost") is not None:
                    log.cost_usd = Decimal(str(round(float(cc["combined_cost"]) / 100.0, 4)))
                an = cobj.get("call_analysis") or {}
                if an.get("call_summary") and not log.appointment_id:
                    log.call_summary = an["call_summary"]
        except Exception:
            pass

    state_code = (payload.patient_state or log.patient_state or "TX").upper()[:2]
    cond = (log.requested_condition or payload.requested_condition or "Appointment Booking Call").strip()
    spec = (log.requested_specialty or payload.requested_specialty or "Family Medicine and Urgent Care").strip()
    pref_time = (log.preferred_time_note or payload.preferred_time_note or "Next available slot").strip()
    notes = (payload.patient_notes or "").strip()

    if not log.appointment_id and not (log.call_summary and len(log.call_summary) > 45):
        summary = (
            f"Patient {log.caller_name} ({state_code}) called clinic voice reception. "
            f"Topic: {cond} ({spec})."
        )
        if notes:
            summary += f" Notes: {notes}"
        log.call_summary = summary

    log.patient_state = state_code
    log.requested_specialty = spec
    log.requested_condition = cond
    log.preferred_time_note = pref_time
    if (payload.transcript or "").strip() and not (log.transcript and len(log.transcript) > len(payload.transcript)):
        log.transcript = payload.transcript.strip()
    if not log.duration_seconds or log.duration_seconds < int(payload.duration_seconds or 1):
        log.duration_seconds = max(1, int(payload.duration_seconds or 10))
    if not log.cost_usd or float(log.cost_usd) <= 0:
        log.cost_usd = _calc_cost_usd(log.duration_seconds)
    log.status = "booked" if log.appointment_id else "completed"
    log.extracted_data = {
        "patient_state": state_code,
        "requested_specialty": spec,
        "requested_condition": cond,
        "preferred_time_note": pref_time,
        "appointment_id": log.appointment_id,
    }
    db.commit()
    db.refresh(log)

    record_audit_event(
        db,
        action="VOICE_RECEPTION_CALL_COMPLETED",
        resource_type="retell_call_log",
        resource_id=log.id,
        actor_user_id=current_user.id,
        actor_role=current_user.role,
        ip_address=request.client.host if request.client else None,
        details={"call_id": log.retell_call_id, "appointment_id": log.appointment_id},
    )

    out = _serialize_call(log)
    if log.appointment_id:
        appt = db.execute(
            select(Appointment)
            .options(selectinload(Appointment.doctor).selectinload(DoctorProfile.user))
            .where(Appointment.id == log.appointment_id)
        ).scalar_one_or_none()
        if appt:
            out["booked_appointment"] = {
                "appointment_id": appt.id,
                "doctor_name": appt.doctor.user.full_name if appt.doctor and appt.doctor.user else "Clinic Physician",
                "condition_category": appt.condition_category,
                "scheduled_label": appt.scheduled_start_utc.strftime("%a, %b %d at %I:%M %p UTC"),
                "visit_type": appt.visit_type,
            }
    return out


def _unwrap_retell_tool_payload(raw: dict) -> tuple[dict, dict]:
    if not isinstance(raw, dict):
        return {}, {}
    args = raw.get("args") if isinstance(raw.get("args"), dict) else raw
    call_obj = raw.get("call") if isinstance(raw.get("call"), dict) else {}
    return args, call_obj


@router.post("/tools/check-availability")
async def retell_custom_tool_check_availability(request: Request, db: Session = Depends(get_db)):
    """Custom Function endpoint for Retell AI agents (supports both flat args & {call, args})."""
    raw = await request.json()
    args, call_obj = _unwrap_retell_tool_payload(raw)
    meta = call_obj.get("metadata") if isinstance(call_obj.get("metadata"), dict) else {}

    state_code = str(args.get("state_code") or meta.get("patient_state") or "TX").upper()[:2]
    doctor_name = args.get("doctor_name") or None

    docs = _find_licensed_doctors(db, state_code)
    if doctor_name:
        m = _match_doctor(docs, str(doctor_name))
        docs = [m] if m else docs
    now = datetime.now(timezone.utc)
    sample_slots = [(now + timedelta(hours=h)).strftime("%Y-%m-%d %H:00") for h in (2, 4, 24, 26)]
    return {
        "state": state_code,
        "doctors": [
            {
                "doctor_id": d.id,
                "doctor_name": d.user.full_name if d.user else "Physician",
                "specialty": d.specialty,
                "video_fee_usd": float(d.live_video_fee_usd),
                "available_slots": sample_slots,
            }
            for d in docs
        ],
    }


@router.post("/tools/book-appointment")
async def retell_custom_tool_book_appointment(request: Request, db: Session = Depends(get_db)):
    """Custom Function endpoint for Retell AI agents to book directly into Doctor Appointments."""
    raw = await request.json()
    args, call_obj = _unwrap_retell_tool_payload(raw)
    meta = call_obj.get("metadata") if isinstance(call_obj.get("metadata"), dict) else {}
    call_id = call_obj.get("call_id")

    chief_complaint = str(args.get("chief_complaint") or "Booked via Clara voice reception").strip()
    rf = evaluate_red_flags(chief_complaint)
    if rf.get("triggered"):
        return {
            "booked": False,
            "emergency": True,
            "message": "Emergency symptoms detected. Instruct the caller to hang up and dial 911 immediately.",
        }

    pat = None
    if meta.get("patient_id"):
        pat = db.get(PatientProfile, str(meta["patient_id"]))
    if not pat and args.get("patient_email"):
        u = db.execute(select(User).where(User.email == str(args["patient_email"]).lower().strip())).scalar_one_or_none()
        if u:
            pat = db.execute(select(PatientProfile).where(PatientProfile.user_id == u.id)).scalar_one_or_none()
    if not pat:
        pat = db.execute(select(PatientProfile)).scalars().first()
    if not pat:
        raise HTTPException(status_code=404, detail="No patient profile available.")

    state_code = str(args.get("state_code") or meta.get("patient_state") or pat.home_state or "TX").upper()[:2]
    docs = _find_licensed_doctors(db, state_code)
    doc = _match_doctor(docs, args.get("doctor_name"))
    if not doc:
        return {"booked": False, "message": f"No approved doctors found in {state_code}."}

    log = None
    if call_id:
        log = db.execute(select(RetellCallLog).where(RetellCallLog.retell_call_id == call_id)).scalar_one_or_none()

    tz_name = str(args.get("patient_timezone") or "America/Chicago")
    start_utc = _parse_local_slot_to_utc(args.get("date_str"), args.get("time_str"), tz_name)
    appt = _book_voice_appointment(
        db,
        pat=pat,
        doc=doc,
        state_code=state_code,
        tz_name=tz_name,
        start_utc=start_utc,
        condition_category=str(args.get("condition_category") or chief_complaint),
        chief_complaint=chief_complaint,
        visit_type=str(args.get("visit_type") or "live_video"),
        log=log,
    )
    doc_name = doc.user.full_name if doc.user else "Doctor"
    if log:
        log.status = "booked"
        log.call_summary = (
            f"Booked appointment ({appt.scheduled_start_utc.strftime('%Y-%m-%d %H:%M UTC')}) "
            f"with {doc_name} for {appt.condition_category} in {state_code}."
        )
        db.commit()

    return {
        "booked": True,
        "appointment_id": appt.id,
        "doctor_name": doc_name,
        "scheduled_start_utc": appt.scheduled_start_utc.isoformat(),
        "condition_category": appt.condition_category,
        "message": f"Confirmed with {doc_name} for {appt.condition_category}.",
    }


@router.post("/webhook")
async def retell_webhook_receiver(request: Request, db: Session = Depends(get_db)):
    """Receives live Retell AI webhook events: call_started, call_ended, call_analyzed."""
    body = await request.json()
    event = body.get("event", "")
    call_obj = body.get("call") or {}
    call_id = call_obj.get("call_id")
    if not call_id:
        return {"received": True, "ignored": "missing call_id"}

    log = db.execute(select(RetellCallLog).where(RetellCallLog.retell_call_id == call_id)).scalar_one_or_none()
    meta = call_obj.get("metadata") or {}
    analysis = call_obj.get("call_analysis") or {}
    custom = analysis.get("custom_analysis_data") or {}

    if not log:
        log = RetellCallLog(
            retell_call_id=call_id,
            patient_id=meta.get("patient_id") or None,
            doctor_id=meta.get("doctor_id") or None,
            call_type=call_obj.get("call_type", "phone_call"),
            caller_name=meta.get("caller_name") or custom.get("caller_name") or "Inbound Clinic Caller",
            caller_phone=call_obj.get("from_number"),
            patient_state=(meta.get("patient_state") or custom.get("patient_state") or "TX")[:2].upper(),
            status="in_progress",
            cost_usd=Decimal("0.0500"),
        )
        db.add(log)

    if event == "call_started":
        log.status = "in_progress"
    elif event in ("call_ended", "call_analyzed"):
        log.status = "booked" if log.appointment_id else "completed"
        if call_obj.get("transcript"):
            log.transcript = call_obj["transcript"]
        if call_obj.get("duration_ms"):
            log.duration_seconds = max(1, int(call_obj["duration_ms"]) // 1000)
        call_cost = call_obj.get("call_cost") or {}
        if call_cost.get("combined_cost") is not None:
            log.cost_usd = Decimal(str(round(float(call_cost["combined_cost"]) / 100.0, 4)))
        elif log.duration_seconds:
            log.cost_usd = _calc_cost_usd(log.duration_seconds)
        if analysis.get("call_summary"):
            log.call_summary = analysis["call_summary"]
        if custom:
            log.extracted_data = custom
            log.requested_specialty = custom.get("requested_specialty") or log.requested_specialty
            log.requested_condition = custom.get("requested_condition") or log.requested_condition
            log.preferred_time_note = custom.get("preferred_time_note") or log.preferred_time_note

    db.commit()
    return {"received": True, "event": event, "call_id": call_id}


@router.get("/calls")
def list_retell_calls(
    current_user: User = Depends(require_roles("doctor", "admin")),
    db: Session = Depends(get_db),
):
    rows = db.execute(select(RetellCallLog).order_by(desc(RetellCallLog.created_at)).limit(100)).scalars().all()
    return {"calls": [_serialize_call(r) for r in rows]}


@router.put("/calls/{log_id}/review")
def mark_retell_call_reviewed(
    log_id: str,
    request: Request,
    current_user: User = Depends(require_roles("doctor", "admin")),
    db: Session = Depends(get_db),
):
    log = db.get(RetellCallLog, log_id)
    if not log:
        raise HTTPException(status_code=404, detail="Call log not found.")
    log.reviewed_by_doctor = True
    log.reviewed_at = datetime.now(timezone.utc)
    if current_user.role == "doctor" and not log.doctor_id:
        doc = db.execute(select(DoctorProfile).where(DoctorProfile.user_id == current_user.id)).scalar_one_or_none()
        if doc:
            log.doctor_id = doc.id
    db.commit()
    db.refresh(log)

    record_audit_event(
        db,
        action="VOICE_CALL_REVIEWED",
        resource_type="retell_call_log",
        resource_id=log.id,
        actor_user_id=current_user.id,
        actor_role=current_user.role,
        ip_address=request.client.host if request.client else None,
    )
    return _serialize_call(log)


@router.get("/admin/analytics")
def get_retell_admin_cost_analytics(
    sync: bool = False,
    month: str | None = None,
    sort: str = "latest",
    current_user: User = Depends(require_roles("admin")),
    db: Session = Depends(get_db),
):
    if sync and _has_live_retell():
        try:
            resp = httpx.post(
                "https://api.retellai.com/v2/list-calls",
                headers={"Authorization": f"Bearer {settings.RETELL_API_KEY}", "Content-Type": "application/json"},
                json={"limit": 50},
                timeout=10.0,
            )
            if resp.status_code == 200:
                items = resp.json() if isinstance(resp.json(), list) else resp.json().get("calls", [])
                for item in items:
                    cid = item.get("call_id")
                    if not cid:
                        continue
                    existing = db.execute(select(RetellCallLog).where(RetellCallLog.retell_call_id == cid)).scalar_one_or_none()
                    dur = max(1, int(item.get("duration_ms", 0) or 0) // 1000)
                    cc = item.get("call_cost") or {}
                    usd_cost = Decimal(str(round(float(cc.get("combined_cost", 0) or 0) / 100.0, 4)))
                    if not existing:
                        existing = RetellCallLog(
                            retell_call_id=cid,
                            call_type=item.get("call_type", "phone_call"),
                            status=item.get("call_status", "completed"),
                            caller_name=(item.get("metadata") or {}).get("caller_name") or "Inbound Caller",
                            caller_phone=item.get("from_number"),
                            patient_state=((item.get("metadata") or {}).get("patient_state") or "US")[:2].upper(),
                            call_summary=(item.get("call_analysis") or {}).get("call_summary") or "Clinic voice call.",
                            transcript=item.get("transcript") or "",
                            duration_seconds=dur,
                            cost_usd=usd_cost,
                        )
                        db.add(existing)
                    else:
                        if dur:
                            existing.duration_seconds = dur
                        if usd_cost > 0:
                            existing.cost_usd = usd_cost
                db.commit()
        except Exception:
            pass

    all_rows = db.execute(select(RetellCallLog).order_by(desc(RetellCallLog.created_at))).scalars().all()
    now = datetime.now(timezone.utc)
    week_ago = now - timedelta(days=7)
    month_ago = now - timedelta(days=30)

    def _cost_val(r: RetellCallLog) -> float:
        c = float(getattr(r, "cost_usd", 0) or 0)
        if c <= 0 and r.duration_seconds:
            return float(_calc_cost_usd(r.duration_seconds))
        return round(c, 4)

    total_spend = sum(_cost_val(r) for r in all_rows)
    weekly_spend = sum(_cost_val(r) for r in all_rows if r.created_at and r.created_at >= week_ago)
    monthly_spend = sum(_cost_val(r) for r in all_rows if r.created_at and r.created_at >= month_ago)
    avg_per_call = (total_spend / len(all_rows)) if all_rows else 0.0

    filtered = list(all_rows)
    if month:
        filtered = [r for r in filtered if r.created_at and r.created_at.strftime("%Y-%m") == month]
    if sort == "oldest":
        filtered.reverse()

    return {
        "retell_live_configured": _has_live_retell(),
        "total_calls": len(all_rows),
        "avg_cost_per_call_usd": round(avg_per_call, 4),
        "weekly_spend_usd": round(weekly_spend, 4),
        "monthly_spend_usd": round(monthly_spend, 4),
        "total_spend_usd": round(total_spend, 4),
        "calls": [
            {
                "id": r.id,
                "retell_call_id": r.retell_call_id,
                "call_type": r.call_type,
                "status": r.status,
                "patient_state": r.patient_state or "US",
                "duration_seconds": r.duration_seconds,
                "cost_usd": _cost_val(r),
                "created_at": r.created_at.isoformat(),
            }
            for r in filtered
        ],
    }
