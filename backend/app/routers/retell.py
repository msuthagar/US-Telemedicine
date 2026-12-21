from datetime import datetime, timezone
import uuid
import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.orm import Session

from app.core.audit import record_audit_event
from app.core.config import settings
from app.core.database import get_db
from app.core.deps import get_current_user, require_roles
from app.models.clinical import RetellCallLog
from app.models.user import DoctorProfile, PatientProfile, User
from app.services.red_flag_gate import evaluate_red_flags

router = APIRouter(prefix="/retell", tags=["Retell AI Clinic Voice Agent"])

CLINIC_GREETING = (
    "Hello! Thank you for calling US Telemedicine Clinic. "
    "I am the Retell AI clinic reception assistant. "
    "Would you like to book an appointment with a licensed doctor or share the reason for your visit?"
)


class RetellWebCallStart(BaseModel):
    state_code: str | None = None
    doctor_id: str | None = None
    requested_specialty: str | None = None


class RetellCallCompleteRequest(BaseModel):
    patient_state: str | None = None
    requested_specialty: str | None = None
    requested_condition: str | None = None
    preferred_time_note: str | None = None
    patient_notes: str = ""
    transcript: str = ""
    duration_seconds: int = Field(default=45, ge=1, le=3600)


def _has_live_retell() -> bool:
    return bool(settings.RETELL_API_KEY and settings.RETELL_AGENT_ID)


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
        "reviewed_by_doctor": c.reviewed_by_doctor,
        "reviewed_at": c.reviewed_at.isoformat() if c.reviewed_at else None,
        "created_at": c.created_at.isoformat(),
    }


@router.get("/config")
def get_retell_config():
    live = _has_live_retell()
    return {
        "configured": live,
        "mode": "live" if live else "interactive_demo",
        "clinic_name": "US Telemedicine Clinic",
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

    retell_call_id = f"retell_{uuid.uuid4().hex[:14]}"
    access_token = None
    mode = "interactive_demo"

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
            mode = "interactive_demo"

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
        call_summary="Retell AI clinic reception call initiated.",
        transcript=f"Retell AI Receptionist: {CLINIC_GREETING}",
        extracted_data={"source": "retell_web_call", "mode": mode},
    )
    db.add(log)
    db.commit()
    db.refresh(log)

    record_audit_event(
        db,
        action="RETELL_AI_CALL_STARTED",
        resource_type="retell_call_log",
        resource_id=log.id,
        actor_user_id=current_user.id,
        actor_role=current_user.role,
        ip_address=request.client.host if request.client else None,
        details={"retell_call_id": retell_call_id, "mode": mode, "state": state_code},
    )
    return {
        "log_id": log.id,
        "call_id": retell_call_id,
        "mode": mode,
        "access_token": access_token,
        "greeting": CLINIC_GREETING,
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
        raise HTTPException(status_code=404, detail="Retell call log not found.")

    combined_text = f"{payload.requested_condition or ''} {payload.patient_notes or ''} {payload.transcript or ''}"
    rf = evaluate_red_flags(combined_text)
    if rf.get("triggered"):
        log.status = "emergency_flagged"
        log.call_summary = f"EMERGENCY RED FLAG DETECTED ({rf.get('severity')}): Patient directed to call 911/988 immediately."
        log.transcript = (payload.transcript or "").strip() or chr(10).join([
        f"Retell AI Receptionist: {CLINIC_GREETING}",
        f"Patient ({log.caller_name}): I am calling from {state_code} about {cond}. {notes}",
        f"Retell AI Receptionist: Thank you. I have logged your request for {spec} ({pref_time}) and shared your call details with our clinic doctor.",
    ])
    log.duration_seconds = payload.duration_seconds
    log.status = "completed"
    log.extracted_data = {
        "patient_state": state_code,
        "requested_specialty": spec,
        "requested_condition": cond,
        "preferred_time_note": pref_time,
        "patient_notes": notes,
        "booking_intent": True,
    }
    db.commit()
    db.refresh(log)

    record_audit_event(
        db,
        action="RETELL_AI_CALL_COMPLETED",
        resource_type="retell_call_log",
        resource_id=log.id,
        actor_user_id=current_user.id,
        actor_role=current_user.role,
        ip_address=request.client.host if request.client else None,
        details={"retell_call_id": log.retell_call_id, "condition": cond},
    )
    return _serialize_call(log)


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
        )
        db.add(log)

    if event == "call_started":
        log.status = "in_progress"
    elif event in ("call_ended", "call_analyzed"):
        log.status = "completed"
        if call_obj.get("transcript"):
            log.transcript = call_obj["transcript"]
        if call_obj.get("duration_ms"):
            log.duration_seconds = max(1, int(call_obj["duration_ms"]) // 1000)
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
        raise HTTPException(status_code=404, detail="Retell call log not found.")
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
        action="RETELL_AI_CALL_REVIEWED",
        resource_type="retell_call_log",
        resource_id=log.id,
        actor_user_id=current_user.id,
        actor_role=current_user.role,
        ip_address=request.client.host if request.client else None,
    )
    return _serialize_call(log)
