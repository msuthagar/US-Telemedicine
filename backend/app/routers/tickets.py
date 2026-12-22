from datetime import datetime, timezone
import uuid
from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import asc, desc, select
from sqlalchemy.orm import Session

from app.core.audit import record_audit_event
from app.core.config import settings
from app.core.database import get_db
from app.core.deps import get_current_user, require_roles
from app.models.clinical import SupportTicket
from app.models.user import User
from app.services.email_service import send_ticket_resolved_email
from app.core.security import validate_and_save_upload

router = APIRouter(prefix="/tickets", tags=["Support Tickets"])


class TicketResolveRequest(BaseModel):
    admin_response: str = Field(min_length=2, max_length=2000)


def _serialize_ticket(t: SupportTicket) -> dict:
    return {
        "id": t.id,
        "ticket_number": t.ticket_number,
        "raised_by_role": t.raised_by_role,
        "raised_by_name": t.raised_by_name,
        "raised_by_email": t.raised_by_email,
        "subject": t.subject,
        "category": t.category,
        "description": t.description,
        "has_attachment": bool(t.attachment_path),
        "attachment_original_name": t.attachment_original_name,
        "status": t.status,
        "admin_response": t.admin_response,
        "resolved_at": t.resolved_at.isoformat() if t.resolved_at else None,
        "created_at": t.created_at.isoformat(),
    }


@router.post("", status_code=201)
async def raise_support_ticket(
    request: Request,
    subject: str = Form(...),
    category: str = Form(default="Platform Bug"),
    description: str = Form(...),
    file: UploadFile | None = File(default=None),
    current_user: User = Depends(require_roles("doctor", "patient")),
    db: Session = Depends(get_db),
):
    att_path = None
    att_name = None
    att_mime = None
    if file is not None and file.filename:
        saved = await validate_and_save_upload(file, category="tickets", allowed_types=("pdf", "jpg", "png", "webp"))
        att_path = saved["relative_path"]
        att_name = saved["original_filename"]
        att_mime = saved["mime_type"]

    t_num = f"TKT-{uuid.uuid4().hex[:6].upper()}"
    ticket = SupportTicket(
        ticket_number=t_num,
        raised_by_user_id=current_user.id,
        raised_by_role=current_user.role,
        raised_by_name=current_user.full_name,
        raised_by_email=current_user.email,
        subject=subject.strip()[:180],
        category=(category or "Platform Bug").strip()[:64],
        description=description.strip(),
        attachment_path=att_path,
        attachment_original_name=att_name,
        attachment_mime_type=att_mime,
        status="open",
    )
    db.add(ticket)
    db.commit()
    db.refresh(ticket)

    record_audit_event(
        db,
        action="SUPPORT_TICKET_RAISED",
        resource_type="support_ticket",
        resource_id=ticket.id,
        actor_user_id=current_user.id,
        actor_role=current_user.role,
        ip_address=request.client.host if request.client else None,
        details={"ticket_number": ticket.ticket_number, "category": ticket.category},
    )
    return _serialize_ticket(ticket)


@router.get("/mine")
def list_my_tickets(
    current_user: User = Depends(require_roles("doctor", "patient")),
    db: Session = Depends(get_db),
):
    rows = db.execute(
        select(SupportTicket)
        .where(SupportTicket.raised_by_user_id == current_user.id)
        .order_by(desc(SupportTicket.created_at))
    ).scalars().all()
    return {"tickets": [_serialize_ticket(r) for r in rows]}


@router.get("")
def list_all_tickets_admin(
    status_filter: str | None = None,
    role: str | None = None,
    month: str | None = None,
    sort: str = "latest",
    current_user: User = Depends(require_roles("admin")),
    db: Session = Depends(get_db),
):
    stmt = select(SupportTicket)
    if status_filter and status_filter != "all":
        stmt = stmt.where(SupportTicket.status == status_filter)
    if role and role != "all":
        stmt = stmt.where(SupportTicket.raised_by_role == role)
    order_col = asc(SupportTicket.created_at) if sort == "oldest" else desc(SupportTicket.created_at)
    rows = db.execute(stmt.order_by(order_col)).scalars().all()

    if month:
        rows = [r for r in rows if r.created_at.strftime("%Y-%m") == month]
    return {"tickets": [_serialize_ticket(r) for r in rows]}


@router.get("/{ticket_id}/attachment")
def download_ticket_attachment(
    ticket_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    t = db.get(SupportTicket, ticket_id)
    if not t or not t.attachment_path:
        raise HTTPException(status_code=404, detail="Ticket attachment not found.")
    if current_user.role != "admin" and t.raised_by_user_id != current_user.id:
        raise HTTPException(status_code=403, detail="Access denied.")
    full_path = (settings.UPLOAD_ROOT / t.attachment_path).resolve()
    if not full_path.exists():
        raise HTTPException(status_code=404, detail="Attachment file missing on disk.")
    return FileResponse(
        path=str(full_path),
        media_type=t.attachment_mime_type or "application/octet-stream",
        filename=t.attachment_original_name or "attachment",
    )


@router.put("/{ticket_id}/resolve")
def resolve_support_ticket(
    ticket_id: str,
    payload: TicketResolveRequest,
    request: Request,
    current_user: User = Depends(require_roles("admin")),
    db: Session = Depends(get_db),
):
    t = db.get(SupportTicket, ticket_id)
    if not t:
        raise HTTPException(status_code=404, detail="Ticket not found.")

    t.status = "resolved"
    t.admin_response = payload.admin_response.strip()
    t.resolved_by_admin_id = current_user.id
    t.resolved_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(t)

    record_audit_event(
        db,
        action="SUPPORT_TICKET_RESOLVED",
        resource_type="support_ticket",
        resource_id=t.id,
        actor_user_id=current_user.id,
        actor_role="admin",
        ip_address=request.client.host if request.client else None,
        details={"ticket_number": t.ticket_number},
    )
    send_ticket_resolved_email(t.raised_by_email, t.raised_by_name, t.ticket_number, t.admin_response)
    return _serialize_ticket(t)
