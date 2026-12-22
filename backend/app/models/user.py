from datetime import date, datetime, timezone
from decimal import Decimal
import uuid
from sqlalchemy import Boolean, Date, DateTime, Float, ForeignKey, JSON, Numeric, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base


class User(Base):
    __tablename__ = "users"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    email: Mapped[str] = mapped_column(String(255), unique=True, nullable=False, index=True)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    role: Mapped[str] = mapped_column(String(20), nullable=False, index=True)  # patient | doctor | admin
    full_name: Mapped[str] = mapped_column(String(160), nullable=False)
    phone_us: Mapped[str | None] = mapped_column(String(32), nullable=True)
    mfa_secret: Mapped[str | None] = mapped_column(String(64), nullable=True)
    mfa_enabled: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    email_verified: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc), nullable=False)

    patient_profile: Mapped["PatientProfile | None"] = relationship(back_populates="user", uselist=False, cascade="all, delete-orphan")
    doctor_profile: Mapped["DoctorProfile | None"] = relationship(back_populates="user", uselist=False, cascade="all, delete-orphan")


class PatientProfile(Base):
    __tablename__ = "patient_profiles"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    user_id: Mapped[str] = mapped_column(String(36), ForeignKey("users.id", ondelete="CASCADE"), unique=True, nullable=False)
    date_of_birth: Mapped[date | None] = mapped_column(Date, nullable=True)
    height_inches: Mapped[float | None] = mapped_column(Float, nullable=True)
    weight_lbs: Mapped[float | None] = mapped_column(Float, nullable=True)
    allergies: Mapped[str] = mapped_column(Text, default="None reported", nullable=False)
    current_medications: Mapped[str] = mapped_column(Text, default="None reported", nullable=False)
    preferred_language: Mapped[str] = mapped_column(String(32), default="English", nullable=False)
    home_state: Mapped[str] = mapped_column(String(2), default="CA", nullable=False, index=True)

    # Preferred US Pharmacy
    preferred_pharmacy_name: Mapped[str | None] = mapped_column(String(160), nullable=True)
    preferred_pharmacy_address: Mapped[str | None] = mapped_column(String(255), nullable=True)
    preferred_pharmacy_ncpdp_id: Mapped[str | None] = mapped_column(String(32), nullable=True)

    # US Health Insurance & Co-Pay Verification
    insurance_plan_type: Mapped[str] = mapped_column(String(24), default="self_pay", nullable=False)  # self_pay | commercial | medicare | medicaid
    insurance_provider: Mapped[str | None] = mapped_column(String(160), nullable=True)
    insurance_member_id_masked: Mapped[str | None] = mapped_column(String(64), nullable=True)
    insurance_group_number: Mapped[str | None] = mapped_column(String(64), nullable=True)
    insurance_copay_usd: Mapped[Decimal] = mapped_column(Numeric(10, 2), default=Decimal("0.00"), nullable=False)
    insurance_card_path: Mapped[str | None] = mapped_column(String(255), nullable=True)
    insurance_card_original_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    insurance_verification_status: Mapped[str] = mapped_column(String(20), default="not_submitted", nullable=False)  # not_submitted | pending | approved | rejected
    insurance_rejection_reason: Mapped[str | None] = mapped_column(Text, nullable=True)

    # Photo ID Upload
    photo_id_path: Mapped[str | None] = mapped_column(String(255), nullable=True)
    photo_id_original_name: Mapped[str | None] = mapped_column(String(255), nullable=True)

    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)
    user: Mapped["User"] = relationship(back_populates="patient_profile")


class DoctorProfile(Base):
    __tablename__ = "doctor_profiles"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    user_id: Mapped[str] = mapped_column(String(36), ForeignKey("users.id", ondelete="CASCADE"), unique=True, nullable=False)
    npi_number: Mapped[str] = mapped_column(String(10), unique=True, nullable=False, index=True)
    specialty: Mapped[str] = mapped_column(String(120), default="Family Medicine", nullable=False, index=True)
    bio: Mapped[str] = mapped_column(Text, default="", nullable=False)
    languages_spoken: Mapped[list[str]] = mapped_column(JSON, default=lambda: ["English"], nullable=False)
    timezone: Mapped[str] = mapped_column(String(64), default="America/New_York", nullable=False)
    live_video_fee_usd: Mapped[Decimal] = mapped_column(Numeric(10, 2), default=Decimal("69.00"), nullable=False)
    async_express_fee_usd: Mapped[Decimal] = mapped_column(Numeric(10, 2), default=Decimal("29.00"), nullable=False)
    kyc_status: Mapped[str] = mapped_column(String(20), default="pending", nullable=False, index=True)  # pending | approved | rejected
    kyc_notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)

    user: Mapped["User"] = relationship(back_populates="doctor_profile")
    state_licenses: Mapped[list["DoctorStateLicense"]] = relationship(back_populates="doctor", cascade="all, delete-orphan")


class DoctorStateLicense(Base):
    __tablename__ = "doctor_state_licenses"
    __table_args__ = (UniqueConstraint("doctor_id", "state_code", name="uq_doctor_state_license"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    doctor_id: Mapped[str] = mapped_column(String(36), ForeignKey("doctor_profiles.id", ondelete="CASCADE"), nullable=False, index=True)
    state_code: Mapped[str] = mapped_column(String(2), nullable=False, index=True)  # Any of 50 US states + DC
    license_number: Mapped[str] = mapped_column(String(64), nullable=False)
    expiration_date: Mapped[date] = mapped_column(Date, nullable=False)
    certificate_file_path: Mapped[str] = mapped_column(String(255), nullable=False)
    certificate_original_name: Mapped[str] = mapped_column(String(255), nullable=False)
    certificate_mime_type: Mapped[str] = mapped_column(String(64), nullable=False)
    verification_status: Mapped[str] = mapped_column(String(20), default="pending", nullable=False, index=True)  # pending | approved | rejected
    reviewed_by_admin_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    rejection_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)

    doctor: Mapped["DoctorProfile"] = relationship(back_populates="state_licenses")