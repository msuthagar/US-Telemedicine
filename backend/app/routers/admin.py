from datetime import datetime, timezone
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import asc, desc, select
from sqlalchemy.orm import Session, selectinload

from app.core.audit import record_audit_event, verify_audit_chain
from app.core.config import US_STATES, settings
from app.core.database import get_db
from app.core.deps import require_roles
from app.models.audit import HipaaAuditLog
from app.models.clinical import Appointment, PaymentTransaction, RoleAccessPolicy
from app.models.user import DoctorProfile, DoctorStateLicense, User

router = APIRouter(prefix="/admin", tags=["System Admin Console"])


DEFAULT_RBAC = {
    "doctor": {
        "allowed_modules": ["own_appointments_only", "patient_chart_assigned", "ai_soap_scribe", "prescriptions_erx", "state_licenses", "retell_calls", "raise_ticket"],
        "patient_phi_access": True,
        "scope_note": "Doctors can only view appointments and patient records specifically scheduled with them.",
    },
    "patient": {
        "allowed_modules": ["find_doctor", "book_appointment", "own_visits_and_records", "retell_voice_call", "profile_and_id", "raise_ticket"],
        "patient_phi_access": True,
        "scope_note": "Patients can only view their own appointments, uploaded documents, and signed prescriptions.",
    },
    "admin": {
        "allowed_modules": ["doctor_kyc_licenses", "role_access_control", "support_tickets", "retell_call_costs", "audit_and_revenue_ledger"],
        "patient_phi_access": False,
        "scope_note": "System Admin manages platform workflows, KYC, tickets, call costs, and audit logs. Patient clinical data is restricted.",
    },
}


class ReviewDecision(BaseModel):
    decision: str = Field(pattern="^(approved|rejected)$")
    reason: str | None = None


class RbacUpdateRequest(BaseModel):
    allowed_modules: list[str]
    scope_note: str | None = None


def _ensure_rbac_rows(db: Session) -> list[RoleAccessPolicy]:
    rows = db.execute(select(RoleAccessPolicy)).scalars().all()
    by_role = {r.role_name: r for r in rows}
    changed = False
    for rname, cfg in DEFAULT_RBAC.items():
        if rname not in by_role:
            db.add(
                RoleAccessPolicy(
                    role_name=rname,
                    allowed_modules=cfg["allowed_modules"],
                    patient_phi_access=cfg["patient_phi_access"],
                    scope_note=cfg["scope_note"],
                )
            )
            changed = True
    if changed:
        db.commit()
        rows = db.execute(select(RoleAccessPolicy)).scalars().all()
    order = {"doctor": 0, "patient": 1, "admin": 2}
    return sorted(rows, key=lambda x: order.get(x.role_name, 9))


@router.get("/rbac")
def get_role_access_policies(
    current_user: User = Depends(require_roles("admin")),
    db: Session = Depends(get_db),
):
    rows = _ensure_rbac_rows(db)
    return {
        "policies": [
            {
                "role_name": r.role_name,
                "allowed_modules": r.allowed_modules or [],
                "patient_phi_access": r.patient_phi_access,
                "scope_note": r.scope_note,
                "updated_at": r.updated_at.isoformat() if r.updated_at else None,
            }
            for r in rows
        ]
    }


@router.put("/rbac/{role_name}")
def update_role_access_policy(
    role_name: str,
    payload: RbacUpdateRequest,
    request: Request,
    current_user: User = Depends(require_roles("admin")),
    db: Session = Depends(get_db),
):
    if role_name not in DEFAULT_RBAC:
        raise HTTPException(status_code=404, detail="Unknown role.")
    _ensure_rbac_rows(db)
    pol = db.get(RoleAccessPolicy, role_name)
    pol.allowed_modules = payload.allowed_modules
    if payload.scope_note is not None:
        pol.scope_note = payload.scope_note.strip()[:255]
    # Enforce hard policy: System Admin never receives patient clinical PHI access
    if role_name == "admin":
        pol.patient_phi_access = False
    pol.updated_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(pol)

    record_audit_event(
        db,
        action="ADMIN_RBAC_UPDATED",
        resource_type="role_access_policy",
        resource_id=role_name,
        actor_user_id=current_user.id,
        actor_role="admin",
        ip_address=request.client.host if request.client else None,
        details={"role_name": role_name, "modules": pol.allowed_modules},
    )
    return {
        "role_name": pol.role_name,
        "allowed_modules": pol.allowed_modules,
        "patient_phi_access": pol.patient_phi_access,
        "scope_note": pol.scope_note,
        "updated_at": pol.updated_at.isoformat(),
    }


@router.get("/doctors/kyc")
def list_doctors_for_kyc(
    current_user: User = Depends(require_roles("admin")),
    db: Session = Depends(get_db),
):
    docs = db.execute(
        select(DoctorProfile)
        .options(selectinload(DoctorProfile.user), selectinload(DoctorProfile.state_licenses))
        .order_by(desc(DoctorProfile.created_at))
    ).scalars().all()

    return {
        "doctors": [
            {
                "doctor_id": d.id,
                "full_name": d.user.full_name,
                "email": d.user.email,
                "npi_number": d.npi_number,
                "specialty": d.specialty,
                "kyc_status": d.kyc_status,
                "live_video_fee_usd": float(d.live_video_fee_usd),
                "async_express_fee_usd": float(d.async_express_fee_usd),
                "created_at": d.created_at.isoformat() if d.created_at else None,
                "state_licenses": [
                    {
                        "id": l.id,
                        "state_code": l.state_code,
                        "state_name": US_STATES.get(l.state_code, l.state_code),
                        "license_number": l.license_number,
                        "expiration_date": str(l.expiration_date),
                        "certificate_original_name": l.certificate_original_name,
                        "certificate_mime_type": l.certificate_mime_type,
                        "verification_status": l.verification_status,
                        "rejection_reason": l.rejection_reason,
                        "reviewed_at": l.reviewed_at.isoformat() if l.reviewed_at else None,
                    }
                    for l in d.state_licenses
                ],
            }
            for d in docs
        ]
    }


@router.get("/licenses/{license_id}/certificate")
def view_state_license_certificate(
    license_id: str,
    current_user: User = Depends(require_roles("admin")),
    db: Session = Depends(get_db),
):
    lic = db.get(DoctorStateLicense, license_id)
    if not lic:
        raise HTTPException(status_code=404, detail="State license not found.")
    full_path = settings.UPLOAD_ROOT / lic.certificate_file_path
    if not full_path.exists():
        raise HTTPException(status_code=404, detail="Certificate file missing on disk.")
    return FileResponse(path=str(full_path), media_type=lic.certificate_mime_type, filename=lic.certificate_original_name)


@router.put("/licenses/{license_id}/review")
def review_state_license(
    license_id: str,
    payload: ReviewDecision,
    request: Request,
    current_user: User = Depends(require_roles("admin")),
    db: Session = Depends(get_db),
):
    lic = db.get(DoctorStateLicense, license_id)
    if not lic:
        raise HTTPException(status_code=404, detail="State license not found.")
    doc = db.execute(
        select(DoctorProfile).options(selectinload(DoctorProfile.state_licenses)).where(DoctorProfile.id == lic.doctor_id)
    ).scalar_one()

    lic.verification_status = payload.decision
    lic.reviewed_by_admin_id = current_user.id
    lic.reviewed_at = datetime.now(timezone.utc)
    lic.rejection_reason = payload.reason if payload.decision == "rejected" else None

    if any(l.verification_status == "approved" for l in doc.state_licenses):
        doc.kyc_status = "approved"
    elif all(l.verification_status == "rejected" for l in doc.state_licenses):
        doc.kyc_status = "rejected"
    else:
        doc.kyc_status = "pending"

    db.commit()

    record_audit_event(
        db,
        action=f"ADMIN_LICENSE_{payload.decision.upper()}",
        resource_type="doctor_state_license",
        resource_id=lic.id,
        actor_user_id=current_user.id,
        actor_role="admin",
        ip_address=request.client.host if request.client else None,
        details={"doctor_id": doc.id, "state_code": lic.state_code, "doctor_kyc_status": doc.kyc_status},
    )
    return {"license_id": lic.id, "state_code": lic.state_code, "verification_status": lic.verification_status, "doctor_kyc_status": doc.kyc_status}


@router.get("/revenue/summary")
def get_revenue_summary(
    month: str | None = None,
    sort: str = "latest",
    current_user: User = Depends(require_roles("admin")),
    db: Session = Depends(get_db),
):
    order_col = asc(PaymentTransaction.created_at) if sort == "oldest" else desc(PaymentTransaction.created_at)
    txs = db.execute(select(PaymentTransaction).order_by(order_col)).scalars().all()
    if month:
        txs = [t for t in txs if t.created_at and t.created_at.strftime("%Y-%m") == month]
    appts = db.execute(select(Appointment)).scalars().all()
    gross = sum(float(t.gross_amount_usd) for t in txs if t.status == "paid")
    commission = sum(float(t.platform_commission_usd) for t in txs if t.status == "paid")
    payouts = sum(float(t.doctor_payout_usd) for t in txs if t.status == "paid")
    return {
        "gross_volume_usd": round(gross, 2),
        "platform_commission_usd": round(commission, 2),
        "doctor_payouts_usd": round(payouts, 2),
        "commission_rate": settings.PLATFORM_COMMISSION_RATE,
        "total_appointments": len(appts),
        "completed_appointments": sum(1 for a in appts if a.status == "completed"),
        "noshow_appointments": sum(1 for a in appts if a.status == "no_show"),
        "recent_transactions": [
            {
                "id": t.id,
                "payment_method": t.payment_method,
                "gross_amount_usd": float(t.gross_amount_usd),
                "platform_commission_usd": float(t.platform_commission_usd),
                "doctor_payout_usd": float(t.doctor_payout_usd),
                "status": t.status,
                "created_at": t.created_at.isoformat(),
            }
            for t in txs[:50]
        ],
    }


@router.get("/audit-logs")
def list_audit_logs(
    limit: int = 120,
    role: str | None = None,
    month: str | None = None,
    date_str: str | None = None,
    action_scope: str = "all",
    sort: str = "latest",
    current_user: User = Depends(require_roles("admin")),
    db: Session = Depends(get_db),
):
    stmt = select(HipaaAuditLog)
    if role and role != "all":
        stmt = stmt.where(HipaaAuditLog.actor_role == role)
    order_col = asc(HipaaAuditLog.sequence_num) if sort == "oldest" else desc(HipaaAuditLog.sequence_num)
    rows = db.execute(stmt.order_by(order_col).limit(min(limit, 300))).scalars().all()

    if action_scope == "logins":
        rows = [r for r in rows if "LOGIN" in (r.action or "") or "LOGOUT" in (r.action or "")]
    if month:
        rows = [r for r in rows if (r.timestamp_iso or "").startswith(month)]
    if date_str:
        rows = [r for r in rows if (r.timestamp_iso or "").startswith(date_str)]

    user_ids = {r.actor_user_id for r in rows if r.actor_user_id}
    users_by_id = {}
    if user_ids:
        for u in db.execute(select(User).where(User.id.in_(user_ids))).scalars().all():
            users_by_id[u.id] = u.full_name

    return {
        "logs": [
            {
                "sequence_num": r.sequence_num,
                "timestamp_iso": r.timestamp_iso,
                "actor_name": users_by_id.get(r.actor_user_id, r.actor_role.title()),
                "actor_role": r.actor_role,
                "action": r.action,
                "resource_type": r.resource_type,
                "ip_address": r.ip_address or "-",
                "record_hash": r.record_hash[:16] + "...",
            }
            for r in rows
        ]
    }


@router.get("/audit-logs/verify")
def verify_hipaa_chain(
    current_user: User = Depends(require_roles("admin")),
    db: Session = Depends(get_db),
):
    return verify_audit_chain(db)
