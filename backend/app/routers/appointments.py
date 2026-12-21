from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
import uuid
from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.orm import Session, selectinload

from app.core.audit import record_audit_event
from app.core.config import ALLOWED_NON_CONTROLLED_CONDITIONS, SUPPORTED_LANGUAGES, US_STATES, settings
from app.core.database import get_db
from app.core.deps import get_current_user, require_roles
from app.core.security import validate_and_save_upload
from app.models.clinical import (
    Appointment,
    AsyncConsultMessage,
    ClinicalNote,
    PatientLabReport,
    PatientVitalLog,
    PaymentTransaction,
    Prescription,
)
from app.models.user import DoctorProfile, DoctorStateLicense, PatientProfile, User
from app.services.allergy_guard import run_prescription_safety_checks
from app.services.erx_service import erx_adapter
from app.services.fhir_video_service import build_fhir_visit_bundle, build_video_room_url, resolve_joinable_video_url
from app.services.gemini_service import (
    generate_doctor_only_draft_rx,
    generate_soap_note,
    process_bilingual_patient_message,
    translate_doctor_instructions,
)
from app.services.noshow_service import apply_noshow_policy, compute_waiting_room_status
from app.services.red_flag_gate import detect_controlled_substances, evaluate_red_flags

router = APIRouter(prefix="/appointments", tags=["Appointments, AI Clinical & eRx"])


class AppointmentCreate(BaseModel):
    doctor_id: str
    visit_type: str = Field(pattern="^(live_video|async_express)$")
    patient_physical_state: str = Field(min_length=2, max_length=2)
    patient_timezone: str = "America/New_York"
    scheduled_start_utc: datetime | None = None
    condition_category: str
    chief_complaint: str = Field(min_length=3)
    preferred_language: str = "English"
    payment_method: str = Field(default="stripe_card", pattern="^(stripe_card|hsa_fsa|insurance_copay)$")


class SoapGenerateRequest(BaseModel):
    visit_notes_or_transcript: str = ""


class SoapSignRequest(BaseModel):
    subjective: str
    objective: str
    assessment: str
    plan: str
    icd10_codes: list[dict] = Field(default_factory=list)
    patient_instructions_en: str


class DraftRxRequest(BaseModel):
    doctor_hint: str = ""


class ManualPrescriptionCreate(BaseModel):
    medication_name: str = Field(min_length=1, max_length=160)
    generic_name: str | None = None
    dosage: str = Field(min_length=1, max_length=80)
    frequency: str = Field(min_length=1, max_length=120)
    duration_days: int = Field(default=7, ge=1, le=180)
    quantity: int = Field(default=14, ge=1, le=360)
    refills: int = Field(default=0, ge=0, le=6)
    instructions_en: str = Field(min_length=2)


class PrescriptionSignRequest(BaseModel):
    medication_name: str
    generic_name: str | None = None
    dosage: str
    frequency: str
    duration_days: int = Field(default=7, ge=1, le=90)
    quantity: int = Field(default=14, ge=1, le=180)
    refills: int = Field(default=0, ge=0, le=3)
    instructions_en: str
    override_allergy_warning: bool = False


def _ensure_participant(db: Session, appointment: Appointment, user: User) -> tuple[PatientProfile, DoctorProfile]:
    pat = db.get(PatientProfile, appointment.patient_id)
    doc = db.get(DoctorProfile, appointment.doctor_id)
    if user.role == "admin":
        return pat, doc
    if user.role == "patient" and pat and pat.user_id == user.id:
        return pat, doc
    if user.role == "doctor" and doc and doc.user_id == user.id:
        return pat, doc
    raise HTTPException(status_code=403, detail="Access denied to this consultation.")


def _serialize_appointment(db: Session, a: Appointment) -> dict:
    pat = db.get(PatientProfile, a.patient_id)
    doc = db.get(DoctorProfile, a.doctor_id)
    pat_u = db.get(User, pat.user_id) if pat else None
    doc_u = db.get(User, doc.user_id) if doc else None
    ws = compute_waiting_room_status(a)
    docs_count = len(
        db.execute(select(PatientLabReport.id).where(PatientLabReport.appointment_id == a.id)).scalars().all()
    )
    rx_count = len(
        db.execute(
            select(Prescription.id).where(
                Prescription.appointment_id == a.id,
                Prescription.visible_to_patient.is_(True),
                Prescription.status != "ai_draft",
            )
        ).scalars().all()
    )

    return {
        "id": a.id,
        "visit_type": a.visit_type,
        "status": a.status,
        "patient_id": a.patient_id,
        "patient_name": pat_u.full_name if pat_u else "Patient",
        "patient_allergies": pat.allergies if pat else "None reported",
        "patient_current_medications": pat.current_medications if pat else "None reported",
        "patient_plan_type": pat.insurance_plan_type if pat else "self_pay",
        "doctor_id": a.doctor_id,
        "doctor_name": doc_u.full_name if doc_u else "Physician",
        "doctor_specialty": doc.specialty if doc else "",
        "doctor_npi": doc.npi_number if doc else "",
        "patient_physical_state": a.patient_physical_state,
        "patient_timezone": a.patient_timezone,
        "scheduled_start_utc": a.scheduled_start_utc.isoformat(),
        "scheduled_end_utc": a.scheduled_end_utc.isoformat(),
        "condition_category": a.condition_category,
        "chief_complaint": a.chief_complaint,
        "preferred_language": a.preferred_language,
        "ai_previsit_brief_en": a.ai_previsit_brief_en,
        "video_room_url": None if a.video_join_locked else a.video_room_url,
        "video_join_locked": a.video_join_locked,
        "patient_checked_in_at": a.patient_checked_in_at.isoformat() if a.patient_checked_in_at else None,
        "insurance_claim_eligible": a.insurance_claim_eligible,
        "noshow_fee_usd": float(a.noshow_fee_usd),
        "noshow_fee_waived_reason": a.noshow_fee_waived_reason,
        "payment_method": a.payment_method,
        "payment_status": a.payment_status,
        "amount_paid_usd": float(a.amount_paid_usd),
        "waiting_room": ws,
        "documents_count": docs_count,
        "prescriptions_count": rx_count,
        "created_at": a.created_at.isoformat(),
    }


@router.get("")
def list_my_appointments(current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    if current_user.role == "patient":
        p = db.execute(select(PatientProfile).where(PatientProfile.user_id == current_user.id)).scalar_one_or_none()
        rows = db.execute(select(Appointment).where(Appointment.patient_id == p.id).order_by(desc(Appointment.created_at))).scalars().all()
    elif current_user.role == "doctor":
        d = db.execute(select(DoctorProfile).where(DoctorProfile.user_id == current_user.id)).scalar_one_or_none()
        rows = db.execute(select(Appointment).where(Appointment.doctor_id == d.id).order_by(desc(Appointment.created_at))).scalars().all()
    else:
        rows = db.execute(select(Appointment).order_by(desc(Appointment.created_at)).limit(50)).scalars().all()

    return {"appointments": [_serialize_appointment(db, a) for a in rows]}


@router.post("", status_code=201)
def create_appointment(
    payload: AppointmentCreate,
    request: Request,
    current_user: User = Depends(require_roles("patient")),
    db: Session = Depends(get_db),
):
    # 1. HARD COMPLIANCE GATE: Deterministic 911/988 Red-Flag Check BEFORE any AI or booking
    rf = evaluate_red_flags(payload.chief_complaint)
    if rf["triggered"]:
        record_audit_event(
            db,
            action=f"RED_FLAG_BLOCK_{rf['severity']}",
            resource_type="triage",
            actor_user_id=current_user.id,
            actor_role="patient",
            ip_address=request.client.host if request.client else None,
            details={"matched_terms": rf["matched_terms"]},
        )
        raise HTTPException(status_code=422, detail={"error_type": "RED_FLAG_EMERGENCY", "red_flag": rf})

    # 2. DEA Controlled-Substance Scope Blocker
    dea = detect_controlled_substances(payload.chief_complaint)
    if dea["blocked"]:
        raise HTTPException(status_code=422, detail={"error_type": "CONTROLLED_SUBSTANCE_BLOCKED", "message": dea["message"]})

    state_code = payload.patient_physical_state.upper().strip()
    if state_code not in US_STATES:
        raise HTTPException(status_code=400, detail="Valid physical US state confirmation required at booking.")
    if payload.condition_category not in ALLOWED_NON_CONTROLLED_CONDITIONS:
        raise HTTPException(status_code=400, detail="Selected condition must be within everyday non-controlled telehealth scope.")
    if payload.preferred_language not in SUPPORTED_LANGUAGES:
        raise HTTPException(status_code=400, detail="Unsupported language.")

    pat = db.execute(select(PatientProfile).where(PatientProfile.user_id == current_user.id)).scalar_one_or_none()
    doc = db.execute(
        select(DoctorProfile).options(selectinload(DoctorProfile.state_licenses)).where(DoctorProfile.id == payload.doctor_id)
    ).scalar_one_or_none()
    if not doc or doc.kyc_status != "approved":
        raise HTTPException(status_code=404, detail="Verified doctor not found.")

    # 3. Verify Doctor holds an Admin-APPROVED, unexpired license in Patient's physical state
    has_state_license = any(
        l.state_code == state_code and l.verification_status == "approved" and l.expiration_date >= date.today()
        for l in doc.state_licenses
    )
    if not has_state_license:
        raise HTTPException(
            status_code=400,
            detail=f"Selected doctor does not hold an active, verified Medical Board license in {state_code}.",
        )

    now = datetime.now(timezone.utc)
    start_utc = payload.scheduled_start_utc or (now + timedelta(minutes=2))
    if start_utc.tzinfo is None:
        start_utc = start_utc.replace(tzinfo=timezone.utc)
    end_utc = start_utc + timedelta(minutes=30)

    # 4. Prevent Double-Booking for Live Video Visits
    if payload.visit_type == "live_video":
        conflict = db.execute(
            select(Appointment).where(
                Appointment.doctor_id == doc.id,
                Appointment.visit_type == "live_video",
                Appointment.status.in_(["scheduled", "waiting", "in_progress"]),
                Appointment.scheduled_start_utc == start_utc,
            )
        ).scalar_one_or_none()
        if conflict:
            raise HTTPException(status_code=409, detail="This slot was just booked by another patient. Please pick another time.")

    # 5. Pricing & Stripe/HSA-FSA/Insurance Co-Pay Checkout Calculation
    base_fee = doc.live_video_fee_usd if payload.visit_type == "live_video" else doc.async_express_fee_usd
    if payload.payment_method == "insurance_copay" and pat.insurance_verification_status == "approved":
        charge_usd = Decimal("0.00") if pat.insurance_plan_type == "medicaid" else pat.insurance_copay_usd
    else:
        charge_usd = base_fee

    # 6. Save patient chief complaint directly (no patient-side Gemini API call)
    appt_id = str(uuid.uuid4())
    appt = Appointment(
        id=appt_id,
        patient_id=pat.id,
        doctor_id=doc.id,
        visit_type=payload.visit_type,
        status="scheduled",
        patient_physical_state=state_code,
        patient_timezone=payload.patient_timezone,
        scheduled_start_utc=start_utc,
        scheduled_end_utc=end_utc,
        condition_category=payload.condition_category,
        chief_complaint=payload.chief_complaint,
        preferred_language=payload.preferred_language,
        ai_previsit_brief_en=None,
        video_room_url=build_video_room_url(appt_id) if payload.visit_type == "live_video" else None,
        payment_method=payload.payment_method,
        payment_status="paid",
        amount_paid_usd=charge_usd,
    )
    db.add(appt)

    # Record initial patient message directly in consult thread
    db.add(
        AsyncConsultMessage(
            appointment_id=appt_id,
            sender_role="patient",
            original_language=payload.preferred_language,
            original_text=payload.chief_complaint,
            translated_en_text=payload.chief_complaint,
            ai_disclosure_badge=None,
        )
    )

    # Record Payment & Platform Commission Split
    commission = (charge_usd * Decimal(str(settings.PLATFORM_COMMISSION_RATE))).quantize(Decimal("0.01"))
    payout = (charge_usd - commission).quantize(Decimal("0.01"))
    db.add(
        PaymentTransaction(
            appointment_id=appt_id,
            patient_id=pat.id,
            doctor_id=doc.id,
            payment_method=payload.payment_method,
            gross_amount_usd=charge_usd,
            platform_commission_usd=commission,
            doctor_payout_usd=payout,
            status="paid",
            stripe_payment_intent_id=f"pi_us_{uuid.uuid4().hex[:14]}",
            insurance_claim_eligible=True,
        )
    )
    db.commit()
    db.refresh(appt)

    record_audit_event(
        db,
        action="APPOINTMENT_BOOKED_AND_PAID",
        resource_type="appointment",
        resource_id=appt.id,
        actor_user_id=current_user.id,
        actor_role="patient",
        ip_address=request.client.host if request.client else None,
        details={"visit_type": appt.visit_type, "state": state_code, "amount_usd": str(charge_usd)},
    )
    return _serialize_appointment(db, appt)


@router.get("/{appointment_id}/waiting-room/status")
def get_waiting_room_status(appointment_id: str, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    appt = db.get(Appointment, appointment_id)
    if not appt:
        raise HTTPException(status_code=404, detail="Appointment not found.")
    _ensure_participant(db, appt, current_user)
    ws = compute_waiting_room_status(appt)
    if ws["expired"] and appt.status != "no_show":
        appt = apply_noshow_policy(db, appt)
        ws = compute_waiting_room_status(appt)
    ws["noshow_fee_usd"] = float(appt.noshow_fee_usd)
    ws["noshow_fee_waived_reason"] = appt.noshow_fee_waived_reason
    return ws


@router.post("/{appointment_id}/waiting-room/check-in")
def patient_waiting_room_checkin(
    appointment_id: str,
    confirmed_physical_state: str = Form(...),
    current_user: User = Depends(require_roles("patient")),
    db: Session = Depends(get_db),
):
    appt = db.get(Appointment, appointment_id)
    if not appt:
        raise HTTPException(status_code=404, detail="Appointment not found.")
    _ensure_participant(db, appt, current_user)

    if confirmed_physical_state.upper().strip() != appt.patient_physical_state:
        raise HTTPException(
            status_code=400,
            detail=f"Physical state mismatch: this doctor booking is verified for {appt.patient_physical_state}. Re-book with a clinician licensed in {confirmed_physical_state.upper()}.",
        )

    ws = compute_waiting_room_status(appt)
    if ws["expired"] or appt.status == "no_show":
        if appt.status != "no_show":
            apply_noshow_policy(db, appt)
        raise HTTPException(status_code=403, detail="15-minute waiting room grace period expired. Visit marked NO_SHOW.")

    appt.patient_checked_in_at = datetime.now(timezone.utc)
    appt.status = "in_progress"
    db.commit()
    db.refresh(appt)
    return _serialize_appointment(db, appt)


@router.get("/{appointment_id}/video-room")
def get_video_room(appointment_id: str, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    appt = db.get(Appointment, appointment_id)
    if not appt:
        raise HTTPException(status_code=404, detail="Appointment not found.")
    _ensure_participant(db, appt, current_user)
    if current_user.role == "doctor" and appt.doctor_joined_at is None:
        appt.doctor_joined_at = datetime.now(timezone.utc)
        if appt.status == "scheduled":
            appt.status = "in_progress"
        db.commit()
    return resolve_joinable_video_url(appt)


@router.get("/{appointment_id}/messages")
def get_consult_messages(appointment_id: str, current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    appt = db.get(Appointment, appointment_id)
    if not appt:
        raise HTTPException(status_code=404, detail="Appointment not found.")
    _ensure_participant(db, appt, current_user)

    msgs = db.execute(
        select(AsyncConsultMessage).where(AsyncConsultMessage.appointment_id == appointment_id).order_by(AsyncConsultMessage.created_at.asc())
    ).scalars().all()
    return [
        {
            "id": m.id,
            "sender_role": m.sender_role,
            "original_language": m.original_language,
            "original_text": m.original_text,
            "translated_en_text": m.translated_en_text,
            "translated_patient_text": m.translated_patient_text,
            "attachment_original_name": m.attachment_original_name,
            "red_flag_triggered": m.red_flag_triggered,
            "ai_disclosure_badge": m.ai_disclosure_badge,
            "created_at": m.created_at.isoformat(),
        }
        for m in msgs
    ]


@router.post("/{appointment_id}/messages")
async def post_consult_message(
    appointment_id: str,
    text: str = Form(...),
    language: str | None = Form(default=None),
    photo: UploadFile | None = File(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    appt = db.get(Appointment, appointment_id)
    if not appt:
        raise HTTPException(status_code=404, detail="Appointment not found.")
    _ensure_participant(db, appt, current_user)

    attachment_path = None
    attachment_name = None
    if photo is not None and photo.filename:
        saved = await validate_and_save_upload(photo, category="labs", allowed_types=("pdf", "jpg", "png", "webp"))
        attachment_path = saved["relative_path"]
        attachment_name = saved["original_filename"]

    if current_user.role == "patient":
        src_lang = language or appt.preferred_language
        rf = evaluate_red_flags(text)
        if rf.get("triggered"):
            db.add(
                AsyncConsultMessage(
                    appointment_id=appt.id,
                    sender_role="patient",
                    original_language=src_lang,
                    original_text=text,
                    red_flag_triggered=True,
                    ai_disclosure_badge="Deterministic 911/988 Emergency Gate",
                )
            )
            db.commit()
            raise HTTPException(status_code=422, detail={"error_type": "RED_FLAG_EMERGENCY", "red_flag": rf})

        msg = AsyncConsultMessage(
            appointment_id=appt.id,
            sender_role="patient",
            original_language=src_lang,
            original_text=text,
            translated_en_text=text,
            attachment_path=attachment_path,
            attachment_original_name=attachment_name,
            ai_disclosure_badge=None,
        )
        db.add(msg)
        db.commit()
        db.refresh(msg)
    else:
        msg = AsyncConsultMessage(
            appointment_id=appt.id,
            sender_role="doctor",
            original_language="English",
            original_text=text,
            translated_en_text=text,
            translated_patient_text=text,
            attachment_path=attachment_path,
            attachment_original_name=attachment_name,
            ai_disclosure_badge=None,
        )
        db.add(msg)
        db.commit()
        db.refresh(msg)

    return {
        "id": msg.id,
        "sender_role": msg.sender_role,
        "original_text": msg.original_text,
        "translated_en_text": msg.translated_en_text,
        "translated_patient_text": msg.translated_patient_text,
        "attachment_original_name": msg.attachment_original_name,
        "ai_disclosure_badge": msg.ai_disclosure_badge,
        "created_at": msg.created_at.isoformat(),
    }


@router.get("/{appointment_id}/patient-context")
def get_doctor_patient_context(
    appointment_id: str,
    current_user: User = Depends(require_roles("doctor", "admin")),
    db: Session = Depends(get_db),
):
    """Feeds Doctor's Split-View Consultation Room with patient labs, vitals, allergies & AI brief."""
    appt = db.get(Appointment, appointment_id)
    if not appt:
        raise HTTPException(status_code=404, detail="Appointment not found.")
    pat, _ = _ensure_participant(db, appt, current_user)
    pat_u = db.get(User, pat.user_id)

    labs = db.execute(select(PatientLabReport).where(PatientLabReport.patient_id == pat.id).order_by(desc(PatientLabReport.created_at))).scalars().all()
    vitals = db.execute(select(PatientVitalLog).where(PatientVitalLog.patient_id == pat.id).order_by(desc(PatientVitalLog.created_at)).limit(5)).scalars().all()
    notes = db.execute(select(ClinicalNote).where(ClinicalNote.appointment_id == appt.id).order_by(desc(ClinicalNote.created_at))).scalars().all()

    return {
        "appointment": _serialize_appointment(db, appt),
        "patient": {
            "full_name": pat_u.full_name,
            "dob": str(pat.date_of_birth) if pat.date_of_birth else "Not provided",
            "height_inches": pat.height_inches,
            "weight_lbs": pat.weight_lbs,
            "allergies": pat.allergies,
            "current_medications": pat.current_medications,
            "preferred_language": pat.preferred_language,
            "preferred_pharmacy_name": pat.preferred_pharmacy_name,
            "preferred_pharmacy_address": pat.preferred_pharmacy_address,
            "preferred_pharmacy_ncpdp_id": pat.preferred_pharmacy_ncpdp_id,
        },
        "documents": [
            {
                "id": l.id,
                "appointment_id": l.appointment_id,
                "title": l.title,
                "document_type": getattr(l, "document_type", "Lab Report") or "Lab Report",
                "original_filename": l.original_filename,
                "mime_type": l.mime_type,
                "created_at": l.created_at.isoformat(),
            }
            for l in labs
        ],
        "labs": [
            {
                "id": l.id,
                "appointment_id": l.appointment_id,
                "title": l.title,
                "document_type": getattr(l, "document_type", "Lab Report") or "Lab Report",
                "original_filename": l.original_filename,
                "mime_type": l.mime_type,
                "created_at": l.created_at.isoformat(),
            }
            for l in labs
        ],
        "recent_vitals": [
            {
                "id": v.id, "systolic_bp": v.systolic_bp, "diastolic_bp": v.diastolic_bp,
                "temperature_f": v.temperature_f, "blood_sugar_mg_dl": v.blood_sugar_mg_dl,
                "pain_level_1_10": v.pain_level_1_10, "doctor_flagged": v.doctor_flagged,
                "flag_reason": v.flag_reason, "created_at": v.created_at.isoformat(),
            }
            for v in vitals
        ],
        "soap_notes": [
            {
                "id": n.id, "subjective": n.subjective, "objective": n.objective, "assessment": n.assessment,
                "plan": n.plan, "icd10_codes": n.icd10_codes, "patient_instructions_en": n.patient_instructions_en,
                "patient_instructions_translated": n.patient_instructions_translated, "reviewed_at": n.reviewed_at.isoformat() if n.reviewed_at else None,
            }
            for n in notes
        ],
    }


@router.post("/{appointment_id}/soap-note/generate")
def generate_ai_soap_scribe(
    appointment_id: str,
    payload: SoapGenerateRequest,
    current_user: User = Depends(require_roles("doctor")),
    db: Session = Depends(get_db),
):
    appt = db.get(Appointment, appointment_id)
    if not appt:
        raise HTTPException(status_code=404, detail="Appointment not found.")
    pat, _ = _ensure_participant(db, appt, current_user)

    soap = generate_soap_note(
        chief_complaint=appt.chief_complaint,
        condition_category=appt.condition_category,
        visit_transcript_or_bullets=payload.visit_notes_or_transcript or (appt.ai_previsit_brief_en or appt.chief_complaint),
        patient_allergies=pat.allergies,
        current_medications=pat.current_medications,
    )
    return {"ai_disclosure_badge": "Built-In AI Medical Scribe Draft — Clinician Review Required", **soap}


@router.put("/{appointment_id}/soap-note/sign")
def sign_soap_note(
    appointment_id: str,
    payload: SoapSignRequest,
    request: Request,
    current_user: User = Depends(require_roles("doctor")),
    db: Session = Depends(get_db),
):
    appt = db.get(Appointment, appointment_id)
    if not appt:
        raise HTTPException(status_code=404, detail="Appointment not found.")
    _, doc = _ensure_participant(db, appt, current_user)

    translated = translate_doctor_instructions(payload.patient_instructions_en, appt.preferred_language)
    note = ClinicalNote(
        appointment_id=appt.id,
        doctor_id=doc.id,
        subjective=payload.subjective,
        objective=payload.objective,
        assessment=payload.assessment,
        plan=payload.plan,
        icd10_codes=payload.icd10_codes,
        patient_instructions_en=payload.patient_instructions_en,
        patient_instructions_translated=translated,
        ai_generated=True,
        ai_reviewed_by=current_user.id,
        reviewed_at=datetime.now(timezone.utc),
    )
    db.add(note)
    appt.status = "completed"
    db.commit()
    db.refresh(note)

    record_audit_event(
        db,
        action="SOAP_NOTE_SIGNED",
        resource_type="clinical_note",
        resource_id=note.id,
        actor_user_id=current_user.id,
        actor_role="doctor",
        ip_address=request.client.host if request.client else None,
        details={"appointment_id": appt.id, "icd10_count": len(payload.icd10_codes)},
    )
    return {
        "id": note.id,
        "reviewed_at": note.reviewed_at.isoformat(),
        "patient_instructions_translated": note.patient_instructions_translated,
    }


@router.get("/{appointment_id}/prescriptions")
def list_appointment_prescriptions(
    appointment_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    appt = db.get(Appointment, appointment_id)
    if not appt:
        raise HTTPException(status_code=404, detail="Appointment not found.")
    _ensure_participant(db, appt, current_user)

    stmt = select(Prescription).where(Prescription.appointment_id == appointment_id)
    # STRICT COMPLIANCE: Patients NEVER see unapproved AI_DRAFT prescriptions
    if current_user.role == "patient":
        stmt = stmt.where(Prescription.visible_to_patient.is_(True), Prescription.status != "ai_draft")

    rows = db.execute(stmt.order_by(desc(Prescription.created_at))).scalars().all()
    return [
        {
            "id": rx.id,
            "status": rx.status,
            "visible_to_patient": rx.visible_to_patient,
            "medication_name": rx.medication_name,
            "generic_name": rx.generic_name,
            "dosage": rx.dosage,
            "frequency": rx.frequency,
            "duration_days": rx.duration_days,
            "quantity": rx.quantity,
            "refills": rx.refills,
            "pharmacy_name": rx.pharmacy_name,
            "pharmacy_address": rx.pharmacy_address,
            "instructions_en": rx.instructions_en,
            "instructions_translated": rx.instructions_translated,
            "allergy_alert_triggered": rx.allergy_alert_triggered,
            "allergy_alert_details": rx.allergy_alert_details,
            "interaction_alert_details": rx.interaction_alert_details,
            "generic_cost_saver_alert": rx.generic_cost_saver_alert,
            "ai_disclosure_badge": rx.ai_disclosure_badge,
            "ai_draft_reviewed_by": rx.ai_draft_reviewed_by,
            "reviewed_at": rx.reviewed_at.isoformat() if rx.reviewed_at else None,
            "erx_reference_id": rx.erx_reference_id,
            "has_pdf": bool(rx.erx_pdf_path),
        }
        for rx in rows
    ]


@router.post("/{appointment_id}/prescriptions/draft", status_code=201)
def create_doctor_only_ai_draft_rx(
    appointment_id: str,
    request: Request,
    payload: DraftRxRequest | None = None,
    current_user: User = Depends(require_roles("doctor")),
    db: Session = Depends(get_db),
):
    """Doctor-Only AI Draft Prescription — strictly hidden from patients until clinician review & signature."""
    appt = db.get(Appointment, appointment_id)
    if not appt:
        raise HTTPException(status_code=404, detail="Appointment not found.")
    pat, doc = _ensure_participant(db, appt, current_user)

    draft_data = generate_doctor_only_draft_rx(
        condition_category=appt.condition_category,
        clinical_brief_en=appt.ai_previsit_brief_en or appt.chief_complaint,
        patient_allergies=pat.allergies,
        current_medications=pat.current_medications,
        preferred_language=appt.preferred_language,
        doctor_hint=(payload.doctor_hint if payload else ""),
    )

    rx = Prescription(
        appointment_id=appt.id,
        patient_id=pat.id,
        doctor_id=doc.id,
        status="ai_draft",
        visible_to_patient=False,  # STRICTLY HIDDEN FROM PATIENTS
        medication_name=draft_data["medication_name"],
        generic_name=draft_data.get("generic_name"),
        dosage=draft_data["dosage"],
        frequency=draft_data["frequency"],
        duration_days=int(draft_data["duration_days"]),
        quantity=int(draft_data["quantity"]),
        refills=0,
        pharmacy_name=pat.preferred_pharmacy_name or "CVS Pharmacy (Patient Preferred)",
        pharmacy_address=pat.preferred_pharmacy_address or f"{appt.patient_physical_state} Local Retail Pharmacy",
        pharmacy_ncpdp_id=pat.preferred_pharmacy_ncpdp_id,
        instructions_en=draft_data["instructions_en"],
        instructions_translated=draft_data["instructions_translated"],
        allergy_alert_triggered=draft_data["allergy_alert_triggered"],
        allergy_alert_details=draft_data["allergy_alert_details"],
        interaction_alert_details=draft_data["interaction_alert_details"],
        generic_cost_saver_alert=draft_data["generic_cost_saver_alert"],
        ai_disclosure_badge=draft_data["ai_disclosure_badge"],
    )
    db.add(rx)
    db.commit()
    db.refresh(rx)

    record_audit_event(
        db,
        action="DOCTOR_AI_DRAFT_RX_CREATED",
        resource_type="prescription",
        resource_id=rx.id,
        actor_user_id=current_user.id,
        actor_role="doctor",
        ip_address=request.client.host if request.client else None,
        details={"medication": rx.medication_name, "allergy_alert": rx.allergy_alert_triggered},
    )
    return {
        "id": rx.id,
        "status": rx.status,
        "visible_to_patient": rx.visible_to_patient,
        "medication_name": rx.medication_name,
        "generic_name": rx.generic_name,
        "dosage": rx.dosage,
        "frequency": rx.frequency,
        "duration_days": rx.duration_days,
        "quantity": rx.quantity,
        "instructions_en": rx.instructions_en,
        "instructions_translated": rx.instructions_translated,
        "allergy_alert_triggered": rx.allergy_alert_triggered,
        "allergy_alert_details": rx.allergy_alert_details,
        "interaction_alert_details": rx.interaction_alert_details,
        "generic_cost_saver_alert": rx.generic_cost_saver_alert,
        "ai_disclosure_badge": rx.ai_disclosure_badge,
    }


@router.post("/{appointment_id}/prescriptions/manual", status_code=201)
def create_manual_prescription_draft(
    appointment_id: str,
    payload: ManualPrescriptionCreate,
    request: Request,
    current_user: User = Depends(require_roles("doctor")),
    db: Session = Depends(get_db),
):
    """Allows a doctor to manually add another medicine to the visit (runs DEA & allergy safety checks)."""
    appt = db.get(Appointment, appointment_id)
    if not appt:
        raise HTTPException(status_code=404, detail="Appointment not found.")
    pat, doc = _ensure_participant(db, appt, current_user)

    dea = detect_controlled_substances(payload.medication_name)
    if dea["blocked"]:
        raise HTTPException(status_code=422, detail=dea["message"])

    safety = run_prescription_safety_checks(
        medication_name=payload.medication_name,
        patient_allergies=pat.allergies,
        current_medications=pat.current_medications,
    )

    rx = Prescription(
        appointment_id=appt.id,
        patient_id=pat.id,
        doctor_id=doc.id,
        status="ai_draft",
        visible_to_patient=False,
        medication_name=payload.medication_name.strip(),
        generic_name=(payload.generic_name or "").strip() or safety["suggested_generic_name"],
        dosage=payload.dosage.strip(),
        frequency=payload.frequency.strip(),
        duration_days=int(payload.duration_days),
        quantity=int(payload.quantity),
        refills=int(payload.refills),
        pharmacy_name=pat.preferred_pharmacy_name or "CVS Pharmacy (Patient Preferred)",
        pharmacy_address=pat.preferred_pharmacy_address or f"{appt.patient_physical_state} Local Retail Pharmacy",
        pharmacy_ncpdp_id=pat.preferred_pharmacy_ncpdp_id,
        instructions_en=payload.instructions_en.strip(),
        instructions_translated=None,
        allergy_alert_triggered=safety["allergy_alert_triggered"],
        allergy_alert_details=safety["allergy_alert_details"],
        interaction_alert_details=safety["interaction_alert_details"],
        generic_cost_saver_alert=safety["generic_cost_saver_alert"],
        ai_disclosure_badge="Clinician Manual Draft — Ready for Review and Signature",
    )
    db.add(rx)
    db.commit()
    db.refresh(rx)

    record_audit_event(
        db,
        action="DOCTOR_MANUAL_RX_DRAFT_CREATED",
        resource_type="prescription",
        resource_id=rx.id,
        actor_user_id=current_user.id,
        actor_role="doctor",
        ip_address=request.client.host if request.client else None,
        details={"medication": rx.medication_name, "allergy_alert": rx.allergy_alert_triggered},
    )
    return {"id": rx.id, "status": rx.status, "medication_name": rx.medication_name}


@router.delete("/{appointment_id}/prescriptions/{rx_id}")
def delete_unsigned_prescription_draft(
    appointment_id: str,
    rx_id: str,
    current_user: User = Depends(require_roles("doctor")),
    db: Session = Depends(get_db),
):
    appt = db.get(Appointment, appointment_id)
    rx = db.get(Prescription, rx_id)
    if not appt or not rx or rx.appointment_id != appt.id:
        raise HTTPException(status_code=404, detail="Prescription draft not found.")
    _ensure_participant(db, appt, current_user)
    if rx.status == "sent_erx" or rx.visible_to_patient:
        raise HTTPException(status_code=400, detail="Signed prescriptions cannot be deleted.")
    db.delete(rx)
    db.commit()
    return {"deleted": True, "id": rx_id}


@router.post("/{appointment_id}/prescriptions/{rx_id}/sign")
def sign_and_send_erx(
    appointment_id: str,
    rx_id: str,
    payload: PrescriptionSignRequest,
    request: Request,
    current_user: User = Depends(require_roles("doctor")),
    db: Session = Depends(get_db),
):
    appt = db.get(Appointment, appointment_id)
    rx = db.get(Prescription, rx_id)
    if not appt or not rx or rx.appointment_id != appt.id:
        raise HTTPException(status_code=404, detail="Prescription draft not found.")
    pat, doc = _ensure_participant(db, appt, current_user)

    # Hard DEA Controlled-Substance Guard
    dea = detect_controlled_substances(payload.medication_name)
    if dea["blocked"]:
        raise HTTPException(status_code=422, detail=dea["message"])

    # Mandatory Re-run of Drug-Allergy & Interaction Guard on Clinician Edits
    safety = run_prescription_safety_checks(
        medication_name=payload.medication_name,
        patient_allergies=pat.allergies,
        current_medications=pat.current_medications,
    )
    if safety["allergy_alert_triggered"] and not payload.override_allergy_warning:
        raise HTTPException(
            status_code=409,
            detail={
                "error_type": "ALLERGY_SAFETY_BLOCK",
                "message": safety["allergy_alert_details"],
            },
        )

    now = datetime.now(timezone.utc)
    rx.medication_name = payload.medication_name
    rx.generic_name = payload.generic_name or safety["suggested_generic_name"]
    rx.dosage = payload.dosage
    rx.frequency = payload.frequency
    rx.duration_days = payload.duration_days
    rx.quantity = payload.quantity
    rx.refills = payload.refills
    rx.instructions_en = payload.instructions_en
    rx.instructions_translated = translate_doctor_instructions(payload.instructions_en, appt.preferred_language)
    rx.allergy_alert_triggered = safety["allergy_alert_triggered"]
    rx.allergy_alert_details = safety["allergy_alert_details"]
    rx.interaction_alert_details = safety["interaction_alert_details"]
    rx.generic_cost_saver_alert = safety["generic_cost_saver_alert"]

    # Texas SB 1188 Clinician Review Audit Stamp
    rx.ai_draft_reviewed_by = current_user.id
    rx.reviewed_at = now
    rx.status = "sent_erx"
    rx.visible_to_patient = True

    state_lic = db.execute(
        select(DoctorStateLicense).where(
            DoctorStateLicense.doctor_id == doc.id,
            DoctorStateLicense.state_code == appt.patient_physical_state,
        )
    ).scalar_one_or_none()

    pat_u = db.get(User, pat.user_id)
    erx_res = erx_adapter.transmit_erx(
        prescription_id=rx.id,
        patient_name=pat_u.full_name,
        patient_dob=str(pat.date_of_birth or "On File"),
        patient_allergies=pat.allergies,
        patient_state=appt.patient_physical_state,
        doctor_name=current_user.full_name,
        doctor_npi=doc.npi_number,
        doctor_state_license=state_lic.license_number if state_lic else "VERIFIED",
        pharmacy_name=rx.pharmacy_name or "Patient Preferred US Pharmacy",
        pharmacy_address=rx.pharmacy_address or f"{appt.patient_physical_state}, USA",
        pharmacy_ncpdp_id=rx.pharmacy_ncpdp_id or "PENDING-NCPDP",
        medication_name=rx.medication_name,
        generic_name=rx.generic_name,
        dosage=rx.dosage,
        frequency=rx.frequency,
        duration_days=rx.duration_days,
        quantity=rx.quantity,
        refills=rx.refills,
        instructions_en=rx.instructions_en,
        instructions_translated=rx.instructions_translated,
        reviewed_by_id=current_user.id,
        reviewed_at=now,
    )
    rx.erx_reference_id = erx_res["erx_reference_id"]
    rx.erx_pdf_path = erx_res["erx_pdf_path"]
    db.commit()
    db.refresh(rx)

    record_audit_event(
        db,
        action="PRESCRIPTION_SIGNED_AND_ERX_SENT",
        resource_type="prescription",
        resource_id=rx.id,
        actor_user_id=current_user.id,
        actor_role="doctor",
        ip_address=request.client.host if request.client else None,
        details={"erx_ref": rx.erx_reference_id, "reviewed_by": current_user.id, "reviewed_at": now.isoformat()},
    )
    return {
        "id": rx.id,
        "status": rx.status,
        "visible_to_patient": rx.visible_to_patient,
        "erx_reference_id": rx.erx_reference_id,
        "ai_draft_reviewed_by": rx.ai_draft_reviewed_by,
        "reviewed_at": rx.reviewed_at.isoformat(),
    }


@router.get("/{appointment_id}/prescriptions/{rx_id}/pdf")
def download_erx_pdf(
    appointment_id: str,
    rx_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    appt = db.get(Appointment, appointment_id)
    rx = db.get(Prescription, rx_id)
    if not appt or not rx or rx.appointment_id != appt.id:
        raise HTTPException(status_code=404, detail="Prescription not found.")
    _ensure_participant(db, appt, current_user)
    if current_user.role == "patient" and not rx.visible_to_patient:
        raise HTTPException(status_code=403, detail="Draft prescriptions are clinician-only.")
    if not rx.erx_pdf_path:
        raise HTTPException(status_code=404, detail="eRx PDF not generated yet.")
    full_path = settings.UPLOAD_ROOT / rx.erx_pdf_path
    if not full_path.exists():
        raise HTTPException(status_code=404, detail="eRx PDF file missing.")
    return FileResponse(path=str(full_path), media_type="application/pdf", filename=f"{rx.erx_reference_id}.pdf")


@router.get("/{appointment_id}/fhir-export")
def export_visit_fhir(
    appointment_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    appt = db.get(Appointment, appointment_id)
    if not appt:
        raise HTTPException(status_code=404, detail="Appointment not found.")
    pat, doc = _ensure_participant(db, appt, current_user)
    pat_u = db.get(User, pat.user_id)
    doc_u = db.get(User, doc.user_id)
    notes = db.execute(select(ClinicalNote).where(ClinicalNote.appointment_id == appt.id)).scalars().all()
    rxs = db.execute(select(Prescription).where(Prescription.appointment_id == appt.id)).scalars().all()
    vitals = db.execute(select(PatientVitalLog).where(PatientVitalLog.appointment_id == appt.id)).scalars().all()
    return build_fhir_visit_bundle(
        appointment=appt,
        patient_user=pat_u,
        patient_profile=pat,
        doctor_user=doc_u,
        doctor_profile=doc,
        notes=notes,
        prescriptions=rxs,
        vitals=vitals,
    )


@router.get("/{appointment_id}/details")
def get_appointment_details(
    appointment_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Returns full visit details for the click-to-view modal: health condition, signed clinical summary, visit documents, and prescribed tablets."""
    appt = db.get(Appointment, appointment_id)
    if not appt:
        raise HTTPException(status_code=404, detail="Appointment not found.")
    pat, _ = _ensure_participant(db, appt, current_user)

    visit_docs = db.execute(
        select(PatientLabReport)
        .where(PatientLabReport.patient_id == pat.id, PatientLabReport.appointment_id == appt.id)
        .order_by(desc(PatientLabReport.created_at))
    ).scalars().all()

    notes = db.execute(
        select(ClinicalNote).where(ClinicalNote.appointment_id == appt.id).order_by(desc(ClinicalNote.created_at))
    ).scalars().all()

    rx_stmt = select(Prescription).where(Prescription.appointment_id == appt.id)
    if current_user.role == "patient":
        rx_stmt = rx_stmt.where(Prescription.visible_to_patient.is_(True), Prescription.status != "ai_draft")
    rxs = db.execute(rx_stmt.order_by(desc(Prescription.created_at))).scalars().all()

    return {
        "appointment": _serialize_appointment(db, appt),
        "clinical_notes": [
            {
                "id": n.id,
                "subjective": n.subjective,
                "objective": n.objective,
                "assessment": n.assessment,
                "plan": n.plan,
                "icd10_codes": n.icd10_codes,
                "patient_instructions_en": n.patient_instructions_en,
                "reviewed_at": n.reviewed_at.isoformat() if n.reviewed_at else None,
            }
            for n in notes
        ],
        "documents": [
            {
                "id": d.id,
                "appointment_id": d.appointment_id,
                "title": d.title,
                "document_type": getattr(d, "document_type", "Lab Report") or "Lab Report",
                "original_filename": d.original_filename,
                "mime_type": d.mime_type,
                "created_at": d.created_at.isoformat(),
            }
            for d in visit_docs
        ],
        "prescriptions": [
            {
                "id": rx.id,
                "status": rx.status,
                "medication_name": rx.medication_name,
                "generic_name": rx.generic_name,
                "dosage": rx.dosage,
                "frequency": rx.frequency,
                "duration_days": rx.duration_days,
                "quantity": rx.quantity,
                "refills": rx.refills,
                "pharmacy_name": rx.pharmacy_name,
                "instructions_en": rx.instructions_en,
                "erx_reference_id": rx.erx_reference_id,
                "has_pdf": bool(rx.erx_pdf_path),
                "reviewed_at": rx.reviewed_at.isoformat() if rx.reviewed_at else None,
            }
            for rx in rxs
        ],
    }


@router.get("/{appointment_id}/documents/{doc_id}/file")
def download_appointment_document(
    appointment_id: str,
    doc_id: str,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Allows both the patient and treating doctor (or admin) to view/download an uploaded medical document."""
    appt = db.get(Appointment, appointment_id)
    if not appt:
        raise HTTPException(status_code=404, detail="Appointment not found.")
    pat, _ = _ensure_participant(db, appt, current_user)
    doc = db.get(PatientLabReport, doc_id)
    if not doc or doc.patient_id != pat.id:
        raise HTTPException(status_code=404, detail="Document not found.")

    full_path = (settings.UPLOAD_ROOT / doc.file_path).resolve()
    if not full_path.exists():
        raise HTTPException(status_code=404, detail="Document file is missing from storage.")

    record_audit_event(
        db,
        action="CLINICAL_DOCUMENT_VIEWED",
        resource_type="patient_lab_report",
        resource_id=doc.id,
        actor_user_id=current_user.id,
        actor_role=current_user.role,
        ip_address=request.client.host if request.client else None,
        details={"appointment_id": appointment_id, "document_type": getattr(doc, "document_type", "Lab Report")},
    )
    return FileResponse(
        path=str(full_path),
        media_type=doc.mime_type or "application/octet-stream",
        filename=doc.original_filename,
    )
