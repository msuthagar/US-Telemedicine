from datetime import datetime, timezone
from decimal import Decimal
import uuid
from sqlalchemy import Boolean, DateTime, Float, ForeignKey, Integer, JSON, Numeric, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class DoctorAvailabilitySlot(Base):
    __tablename__ = "doctor_availability_slots"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    doctor_id: Mapped[str] = mapped_column(String(36), ForeignKey("doctor_profiles.id", ondelete="CASCADE"), nullable=False, index=True)
    day_of_week: Mapped[int] = mapped_column(Integer, nullable=False)  # 0=Mon .. 6=Sun
    start_time_local: Mapped[str] = mapped_column(String(5), nullable=False)  # "09:00"
    end_time_local: Mapped[str] = mapped_column(String(5), nullable=False)    # "17:00"
    slot_duration_minutes: Mapped[int] = mapped_column(Integer, default=30, nullable=False)
    timezone: Mapped[str] = mapped_column(String(64), default="America/New_York", nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)


class Appointment(Base):
    __tablename__ = "appointments"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    patient_id: Mapped[str] = mapped_column(String(36), ForeignKey("patient_profiles.id", ondelete="CASCADE"), nullable=False, index=True)
    doctor_id: Mapped[str] = mapped_column(String(36), ForeignKey("doctor_profiles.id", ondelete="CASCADE"), nullable=False, index=True)
    visit_type: Mapped[str] = mapped_column(String(24), nullable=False)  # live_video | async_express
    status: Mapped[str] = mapped_column(String(24), default="scheduled", nullable=False, index=True)  # scheduled | waiting | in_progress | completed | no_show | cancelled

    patient_physical_state: Mapped[str] = mapped_column(String(2), nullable=False, index=True)
    patient_timezone: Mapped[str] = mapped_column(String(64), default="America/New_York", nullable=False)
    scheduled_start_utc: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    scheduled_end_utc: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)

    condition_category: Mapped[str] = mapped_column(String(120), nullable=False)
    chief_complaint: Mapped[str] = mapped_column(Text, default="", nullable=False)
    preferred_language: Mapped[str] = mapped_column(String(32), default="English", nullable=False)
    ai_previsit_brief_en: Mapped[str | None] = mapped_column(Text, nullable=True)

    # Video & 15-Minute Waiting Room / No-Show Compliance
    video_room_url: Mapped[str | None] = mapped_column(String(255), nullable=True)
    video_join_locked: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    patient_checked_in_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    doctor_joined_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    noshow_marked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    insurance_claim_eligible: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    noshow_fee_usd: Mapped[Decimal] = mapped_column(Numeric(10, 2), default=Decimal("0.00"), nullable=False)
    noshow_fee_waived_reason: Mapped[str | None] = mapped_column(String(160), nullable=True)

    # Payment Summary
    payment_method: Mapped[str] = mapped_column(String(32), default="stripe_card", nullable=False)
    payment_status: Mapped[str] = mapped_column(String(24), default="paid", nullable=False)
    amount_paid_usd: Mapped[Decimal] = mapped_column(Numeric(10, 2), default=Decimal("69.00"), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)


class AsyncConsultMessage(Base):
    __tablename__ = "async_consult_messages"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    appointment_id: Mapped[str] = mapped_column(String(36), ForeignKey("appointments.id", ondelete="CASCADE"), nullable=False, index=True)
    sender_role: Mapped[str] = mapped_column(String(20), nullable=False)  # patient | doctor | ai
    original_language: Mapped[str] = mapped_column(String(32), default="English", nullable=False)
    original_text: Mapped[str] = mapped_column(Text, nullable=False)
    translated_en_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    translated_patient_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    attachment_path: Mapped[str | None] = mapped_column(String(255), nullable=True)
    attachment_original_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    red_flag_triggered: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    ai_disclosure_badge: Mapped[str | None] = mapped_column(String(160), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)


class ClinicalNote(Base):
    __tablename__ = "clinical_notes"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    appointment_id: Mapped[str] = mapped_column(String(36), ForeignKey("appointments.id", ondelete="CASCADE"), nullable=False, index=True)
    doctor_id: Mapped[str] = mapped_column(String(36), ForeignKey("doctor_profiles.id", ondelete="CASCADE"), nullable=False)
    subjective: Mapped[str] = mapped_column(Text, default="", nullable=False)
    objective: Mapped[str] = mapped_column(Text, default="", nullable=False)
    assessment: Mapped[str] = mapped_column(Text, default="", nullable=False)
    plan: Mapped[str] = mapped_column(Text, default="", nullable=False)
    icd10_codes: Mapped[list[dict]] = mapped_column(JSON, default=list, nullable=False)
    patient_instructions_en: Mapped[str] = mapped_column(Text, default="", nullable=False)
    patient_instructions_translated: Mapped[str | None] = mapped_column(Text, nullable=True)
    ai_generated: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    ai_reviewed_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)


class Prescription(Base):
    __tablename__ = "prescriptions"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    appointment_id: Mapped[str] = mapped_column(String(36), ForeignKey("appointments.id", ondelete="CASCADE"), nullable=False, index=True)
    patient_id: Mapped[str] = mapped_column(String(36), ForeignKey("patient_profiles.id", ondelete="CASCADE"), nullable=False, index=True)
    doctor_id: Mapped[str] = mapped_column(String(36), ForeignKey("doctor_profiles.id", ondelete="CASCADE"), nullable=False, index=True)
    status: Mapped[str] = mapped_column(String(24), default="ai_draft", nullable=False, index=True)  # ai_draft | approved_signed | sent_erx | cancelled
    visible_to_patient: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)  # STRICTLY False until clinician signs

    medication_name: Mapped[str] = mapped_column(String(160), nullable=False)
    generic_name: Mapped[str | None] = mapped_column(String(160), nullable=True)
    dosage: Mapped[str] = mapped_column(String(80), nullable=False)
    frequency: Mapped[str] = mapped_column(String(120), nullable=False)
    duration_days: Mapped[int] = mapped_column(Integer, default=7, nullable=False)
    quantity: Mapped[int] = mapped_column(Integer, default=14, nullable=False)
    refills: Mapped[int] = mapped_column(Integer, default=0, nullable=False)

    pharmacy_name: Mapped[str | None] = mapped_column(String(160), nullable=True)
    pharmacy_address: Mapped[str | None] = mapped_column(String(255), nullable=True)
    pharmacy_ncpdp_id: Mapped[str | None] = mapped_column(String(32), nullable=True)

    instructions_en: Mapped[str] = mapped_column(Text, default="", nullable=False)
    instructions_translated: Mapped[str | None] = mapped_column(Text, nullable=True)

    # Safety & Texas SB 1188 Compliance Fields
    allergy_alert_triggered: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    allergy_alert_details: Mapped[str | None] = mapped_column(Text, nullable=True)
    interaction_alert_details: Mapped[str | None] = mapped_column(Text, nullable=True)
    generic_cost_saver_alert: Mapped[str | None] = mapped_column(Text, nullable=True)
    ai_disclosure_badge: Mapped[str] = mapped_column(String(160), default="AI-Assisted Clinical Draft — Requires Licensed Clinician Review", nullable=False)
    ai_draft_reviewed_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    erx_reference_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    erx_pdf_path: Mapped[str | None] = mapped_column(String(255), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)


class PatientLabReport(Base):
    __tablename__ = "patient_lab_reports"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    patient_id: Mapped[str] = mapped_column(String(36), ForeignKey("patient_profiles.id", ondelete="CASCADE"), nullable=False, index=True)
    appointment_id: Mapped[str | None] = mapped_column(String(36), ForeignKey("appointments.id", ondelete="SET NULL"), nullable=True)
    title: Mapped[str] = mapped_column(String(160), nullable=False)
    document_type: Mapped[str] = mapped_column(String(48), default="Lab Report", nullable=False)
    file_path: Mapped[str] = mapped_column(String(255), nullable=False)
    original_filename: Mapped[str] = mapped_column(String(255), nullable=False)
    mime_type: Mapped[str] = mapped_column(String(64), nullable=False)
    ai_explanation_en: Mapped[str | None] = mapped_column(Text, nullable=True)
    ai_explanation_translated: Mapped[str | None] = mapped_column(Text, nullable=True)
    flagged_values: Mapped[list[dict]] = mapped_column(JSON, default=list, nullable=False)
    doctor_questions: Mapped[list[str]] = mapped_column(JSON, default=list, nullable=False)
    ai_disclosure_badge: Mapped[str] = mapped_column(String(160), default="AI Educational Summary — Not a Medical Diagnosis", nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)


class PatientVitalLog(Base):
    __tablename__ = "patient_vital_logs"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    patient_id: Mapped[str] = mapped_column(String(36), ForeignKey("patient_profiles.id", ondelete="CASCADE"), nullable=False, index=True)
    appointment_id: Mapped[str | None] = mapped_column(String(36), ForeignKey("appointments.id", ondelete="SET NULL"), nullable=True)
    systolic_bp: Mapped[int | None] = mapped_column(Integer, nullable=True)
    diastolic_bp: Mapped[int | None] = mapped_column(Integer, nullable=True)
    temperature_f: Mapped[float | None] = mapped_column(Float, nullable=True)
    blood_sugar_mg_dl: Mapped[int | None] = mapped_column(Integer, nullable=True)
    pain_level_1_10: Mapped[int | None] = mapped_column(Integer, nullable=True)
    symptoms_note: Mapped[str] = mapped_column(Text, default="", nullable=False)
    day3_checkin_prompt: Mapped[str | None] = mapped_column(Text, nullable=True)
    day3_ai_assessment: Mapped[str | None] = mapped_column(Text, nullable=True)
    doctor_flagged: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False, index=True)
    flag_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)


class PaymentTransaction(Base):
    __tablename__ = "payment_transactions"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    appointment_id: Mapped[str] = mapped_column(String(36), ForeignKey("appointments.id", ondelete="CASCADE"), nullable=False, index=True)
    patient_id: Mapped[str] = mapped_column(String(36), ForeignKey("patient_profiles.id", ondelete="CASCADE"), nullable=False)
    doctor_id: Mapped[str] = mapped_column(String(36), ForeignKey("doctor_profiles.id", ondelete="CASCADE"), nullable=False)
    payment_method: Mapped[str] = mapped_column(String(32), nullable=False)  # stripe_card | hsa_fsa | insurance_copay | medicaid_exempt
    gross_amount_usd: Mapped[Decimal] = mapped_column(Numeric(10, 2), nullable=False)
    platform_commission_usd: Mapped[Decimal] = mapped_column(Numeric(10, 2), nullable=False)
    doctor_payout_usd: Mapped[Decimal] = mapped_column(Numeric(10, 2), nullable=False)
    status: Mapped[str] = mapped_column(String(24), default="paid", nullable=False)  # paid | refunded | waived | pending
    stripe_payment_intent_id: Mapped[str | None] = mapped_column(String(80), nullable=True)
    insurance_claim_eligible: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)


class RetellCallLog(Base):
    __tablename__ = "retell_call_logs"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    retell_call_id: Mapped[str] = mapped_column(String(80), unique=True, nullable=False, index=True)
    patient_id: Mapped[str | None] = mapped_column(String(36), ForeignKey("patient_profiles.id", ondelete="SET NULL"), nullable=True, index=True)
    doctor_id: Mapped[str | None] = mapped_column(String(36), ForeignKey("doctor_profiles.id", ondelete="SET NULL"), nullable=True, index=True)
    appointment_id: Mapped[str | None] = mapped_column(String(36), ForeignKey("appointments.id", ondelete="SET NULL"), nullable=True)
    call_type: Mapped[str] = mapped_column(String(24), default="web_call", nullable=False)
    status: Mapped[str] = mapped_column(String(24), default="completed", nullable=False, index=True)
    caller_name: Mapped[str] = mapped_column(String(160), default="Patient", nullable=False)
    caller_phone: Mapped[str | None] = mapped_column(String(32), nullable=True)
    patient_state: Mapped[str | None] = mapped_column(String(2), nullable=True)
    requested_specialty: Mapped[str | None] = mapped_column(String(120), nullable=True)
    requested_condition: Mapped[str | None] = mapped_column(String(160), nullable=True)
    preferred_time_note: Mapped[str | None] = mapped_column(String(160), nullable=True)
    call_summary: Mapped[str] = mapped_column(Text, default="", nullable=False)
    transcript: Mapped[str] = mapped_column(Text, default="", nullable=False)
    extracted_data: Mapped[dict] = mapped_column(JSON, default=dict, nullable=False)
    duration_seconds: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    cost_usd: Mapped[Decimal] = mapped_column(Numeric(10, 4), default=Decimal("0.0000"), nullable=False)
    reviewed_by_doctor: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False, index=True)
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)


class EmailOtpCode(Base):
    __tablename__ = "email_otp_codes"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    email: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    otp_hash: Mapped[str] = mapped_column(String(128), nullable=False)
    purpose: Mapped[str] = mapped_column(String(32), default="registration", nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    used: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)


class SupportTicket(Base):
    __tablename__ = "support_tickets"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    ticket_number: Mapped[str] = mapped_column(String(24), unique=True, nullable=False, index=True)
    raised_by_user_id: Mapped[str] = mapped_column(String(36), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    raised_by_role: Mapped[str] = mapped_column(String(24), nullable=False, index=True)
    raised_by_name: Mapped[str] = mapped_column(String(160), nullable=False)
    raised_by_email: Mapped[str] = mapped_column(String(255), nullable=False)
    subject: Mapped[str] = mapped_column(String(180), nullable=False)
    category: Mapped[str] = mapped_column(String(64), default="Platform Bug", nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False)
    attachment_path: Mapped[str | None] = mapped_column(String(255), nullable=True)
    attachment_original_name: Mapped[str | None] = mapped_column(String(180), nullable=True)
    attachment_mime_type: Mapped[str | None] = mapped_column(String(80), nullable=True)
    status: Mapped[str] = mapped_column(String(24), default="open", nullable=False, index=True)
    admin_response: Mapped[str | None] = mapped_column(Text, nullable=True)
    resolved_by_admin_id: Mapped[str | None] = mapped_column(String(36), ForeignKey("users.id"), nullable=True)
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)


class RoleAccessPolicy(Base):
    __tablename__ = "role_access_policies"

    role_name: Mapped[str] = mapped_column(String(24), primary_key=True)
    allowed_modules: Mapped[list] = mapped_column(JSON, default=list, nullable=False)
    patient_phi_access: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    scope_note: Mapped[str] = mapped_column(String(255), default="", nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)
