from datetime import date, datetime, timedelta, timezone
import hashlib
import re
import secrets
import pyotp
from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import desc, select
from sqlalchemy.orm import Session

from app.core.audit import record_audit_event
from app.core.config import US_STATES, US_TIMEZONES, settings
from app.core.database import get_db
from app.core.deps import get_current_user
from app.core.security import (
    create_access_token,
    decode_token,
    generate_mfa_secret,
    get_mfa_provisioning_uri,
    hash_password,
    revoke_session,
    touch_session,
    verify_mfa_code,
    verify_password,
)
from app.models.clinical import EmailOtpCode
from app.models.user import DoctorProfile, PatientProfile, User
from app.services.email_service import (
    send_login_success_email,
    send_registration_otp_email,
    smtp_configured,
)

router = APIRouter(prefix="/auth", tags=["Authentication, SMTP OTP & MFA"])


class PatientRegisterRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8)
    full_name: str = Field(min_length=2, max_length=160)
    phone_us: str = Field(min_length=7, max_length=32)
    date_of_birth: date | None = None
    height_inches: float | None = Field(default=66.0, ge=20, le=108)
    weight_lbs: float | None = Field(default=155.0, ge=10, le=900)
    allergies: str = "None reported"
    current_medications: str = "None reported"
    preferred_language: str = "English"
    home_state: str = "CA"
    insurance_plan_type: str = "self_pay"


class DoctorRegisterRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8)
    full_name: str = Field(min_length=2, max_length=160)
    phone_us: str = Field(min_length=7, max_length=32)
    npi_number: str = Field(min_length=10, max_length=10)
    specialty: str = "Family Medicine"
    bio: str = ""
    languages_spoken: list[str] = Field(default_factory=lambda: ["English"])
    timezone: str = "America/New_York"
    live_video_fee_usd: float = Field(default=69.0, ge=20.0, le=500.0)
    async_express_fee_usd: float = Field(default=29.0, ge=15.0, le=250.0)


class LoginRequest(BaseModel):
    email: EmailStr
    password: str


class EmailOtpVerifyRequest(BaseModel):
    email: EmailStr
    otp: str = Field(min_length=6, max_length=6)


class EmailOtpResendRequest(BaseModel):
    email: EmailStr


class MfaVerifyRequest(BaseModel):
    mfa_challenge_token: str
    code: str = Field(min_length=6, max_length=8)


class SessionLogoutRequest(BaseModel):
    reason: str = "user_logout"


def _hash_otp(email: str, code: str) -> str:
    raw = f"{email.lower().strip()}:{code.strip()}:{settings.JWT_SECRET_KEY}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _issue_registration_otp(db: Session, user: User) -> tuple[str, dict]:
    code = f"{secrets.randbelow(900000) + 100000:06d}"
    otp_row = EmailOtpCode(
        email=user.email.lower(),
        otp_hash=_hash_otp(user.email, code),
        purpose="registration",
        expires_at=datetime.now(timezone.utc) + timedelta(minutes=10),
        used=False,
    )
    db.add(otp_row)
    db.commit()
    mail_res = send_registration_otp_email(user.email, user.full_name, code, user.role)
    return code, mail_res


def _serialize_user(user: User) -> dict:
    data = {
        "id": user.id,
        "email": user.email,
        "role": user.role,
        "full_name": user.full_name,
        "phone_us": user.phone_us,
        "mfa_enabled": user.mfa_enabled,
        "email_verified": getattr(user, "email_verified", True),
    }
    if user.role == "patient" and user.patient_profile:
        p = user.patient_profile
        data["patient_profile_id"] = p.id
        data["home_state"] = p.home_state
        data["preferred_language"] = "English"
        data["insurance_plan_type"] = p.insurance_plan_type
        data["insurance_verification_status"] = p.insurance_verification_status
    elif user.role == "doctor" and user.doctor_profile:
        d = user.doctor_profile
        data["doctor_profile_id"] = d.id
        data["npi_number"] = d.npi_number
        data["specialty"] = d.specialty
        data["kyc_status"] = d.kyc_status
        data["timezone"] = d.timezone
    return data


@router.post("/register/patient", status_code=status.HTTP_201_CREATED)
def register_patient(payload: PatientRegisterRequest, request: Request, db: Session = Depends(get_db)):
    state_code = payload.home_state.upper().strip()
    if state_code not in US_STATES:
        raise HTTPException(status_code=400, detail="Invalid US state code. Must be one of 50 US states or DC.")
    if payload.insurance_plan_type not in ("self_pay", "commercial", "medicaid", "medicare"):
        raise HTTPException(status_code=400, detail="Invalid insurance_plan_type.")

    email_clean = payload.email.lower().strip()
    existing = db.execute(select(User).where(User.email == email_clean)).scalar_one_or_none()
    if existing:
        raise HTTPException(status_code=409, detail="This email is already registered. Please sign in with your email and password.")

    user = User(
        email=email_clean,
        password_hash=hash_password(payload.password),
        role="patient",
        full_name=payload.full_name.strip(),
        phone_us=payload.phone_us.strip(),
        mfa_enabled=False,
        email_verified=False,
    )
    db.add(user)
    db.flush()

    profile = PatientProfile(
        user_id=user.id,
        date_of_birth=payload.date_of_birth,
        height_inches=payload.height_inches,
        weight_lbs=payload.weight_lbs,
        allergies=payload.allergies.strip() or "None reported",
        current_medications=payload.current_medications.strip() or "None reported",
        preferred_language="English",
        home_state=state_code,
        insurance_plan_type=payload.insurance_plan_type,
    )
    db.add(profile)
    db.commit()
    db.refresh(user)

    otp_code, mail_res = _issue_registration_otp(db, user)
    record_audit_event(
        db,
        action="PATIENT_REGISTERED_OTP_SENT",
        resource_type="user",
        resource_id=user.id,
        actor_user_id=user.id,
        actor_role="patient",
        ip_address=request.client.host if request.client else None,
        details={"home_state": state_code, "smtp_mode": mail_res.get("mode")},
    )
    res = {
        "otp_required": True,
        "email": user.email,
        "role": "patient",
        "smtp_configured": smtp_configured(),
        "message": "A 6-digit verification OTP has been sent to your email. Enter it to activate your account.",
    }
    if settings.ENVIRONMENT == "development" and not mail_res.get("sent"):
        res["dev_otp_code"] = otp_code
    return res


@router.post("/register/doctor", status_code=status.HTTP_201_CREATED)
def register_doctor(payload: DoctorRegisterRequest, request: Request, db: Session = Depends(get_db)):
    if not re.fullmatch(r"\d{10}", payload.npi_number.strip()):
        raise HTTPException(status_code=400, detail="US NPI number must be exactly 10 digits.")
    if payload.timezone not in US_TIMEZONES:
        raise HTTPException(status_code=400, detail=f"Timezone must be a valid US timezone: {', '.join(US_TIMEZONES)}")

    email_clean = payload.email.lower().strip()
    if db.execute(select(User).where(User.email == email_clean)).scalar_one_or_none():
        raise HTTPException(status_code=409, detail="This email is already registered. Please sign in with your email and password.")
    if db.execute(select(DoctorProfile).where(DoctorProfile.npi_number == payload.npi_number.strip())).scalar_one_or_none():
        raise HTTPException(status_code=409, detail="This 10-digit NPI number is already registered.")

    mfa_secret = generate_mfa_secret()
    user = User(
        email=email_clean,
        password_hash=hash_password(payload.password),
        role="doctor",
        full_name=payload.full_name.strip(),
        phone_us=payload.phone_us.strip(),
        mfa_secret=mfa_secret,
        mfa_enabled=True,
        email_verified=False,
    )
    db.add(user)
    db.flush()

    doc = DoctorProfile(
        user_id=user.id,
        npi_number=payload.npi_number.strip(),
        specialty=payload.specialty.strip(),
        bio=payload.bio.strip(),
        languages_spoken=["English"],
        timezone=payload.timezone,
        live_video_fee_usd=payload.live_video_fee_usd,
        async_express_fee_usd=payload.async_express_fee_usd,
        kyc_status="pending",
    )
    db.add(doc)
    db.commit()
    db.refresh(user)

    otp_code, mail_res = _issue_registration_otp(db, user)
    record_audit_event(
        db,
        action="DOCTOR_REGISTERED_OTP_SENT",
        resource_type="doctor_profile",
        resource_id=doc.id,
        actor_user_id=user.id,
        actor_role="doctor",
        ip_address=request.client.host if request.client else None,
        details={"npi_number": doc.npi_number, "specialty": doc.specialty, "smtp_mode": mail_res.get("mode")},
    )
    res = {
        "otp_required": True,
        "email": user.email,
        "role": "doctor",
        "smtp_configured": smtp_configured(),
        "mfa_provisioning_uri": get_mfa_provisioning_uri(mfa_secret, user.email),
        "message": "Doctor account created in Pending KYC status. Enter the 6-digit email OTP to verify your email.",
    }
    if settings.ENVIRONMENT == "development" and not mail_res.get("sent"):
        res["dev_otp_code"] = otp_code
    return res


@router.post("/verify-email-otp")
def verify_email_otp(payload: EmailOtpVerifyRequest, request: Request, db: Session = Depends(get_db)):
    email_clean = payload.email.lower().strip()
    user = db.execute(select(User).where(User.email == email_clean)).scalar_one_or_none()
    if not user:
        raise HTTPException(status_code=404, detail="No pending registration found for this email.")
    if user.email_verified:
        raise HTTPException(status_code=400, detail="Email is already verified. Please sign in with your email and password.")

    latest = db.execute(
        select(EmailOtpCode)
        .where(EmailOtpCode.email == email_clean, EmailOtpCode.used.is_(False))
        .order_by(desc(EmailOtpCode.created_at))
    ).scalars().first()

    now = datetime.now(timezone.utc)
    if not latest or latest.expires_at < now or latest.otp_hash != _hash_otp(email_clean, payload.otp):
        raise HTTPException(status_code=400, detail="Invalid or expired 6-digit email OTP.")

    latest.used = True
    user.email_verified = True
    db.commit()
    db.refresh(user)

    ip = request.client.host if request.client else None
    record_audit_event(
        db,
        action="EMAIL_OTP_VERIFIED",
        resource_type="user",
        resource_id=user.id,
        actor_user_id=user.id,
        actor_role=user.role,
        ip_address=ip,
    )

    if user.role == "patient":
        token, _ = create_access_token(user_id=user.id, role=user.role, mfa_verified=True)
        send_login_success_email(user.email, user.full_name, user.role, ip)
        return {
            "verified": True,
            "access_token": token,
            "token_type": "bearer",
            "user": _serialize_user(user),
            "message": "Email verified and login successful.",
        }

    return {
        "verified": True,
        "role": user.role,
        "message": "Email verified. Sign in with your email and password to upload your state medical licenses.",
    }


@router.post("/resend-otp")
def resend_registration_otp(payload: EmailOtpResendRequest, db: Session = Depends(get_db)):
    email_clean = payload.email.lower().strip()
    user = db.execute(select(User).where(User.email == email_clean)).scalar_one_or_none()
    if not user:
        raise HTTPException(status_code=404, detail="No account found with this email.")
    if user.email_verified:
        raise HTTPException(status_code=400, detail="This account is already verified. Sign in with your password.")

    otp_code, mail_res = _issue_registration_otp(db, user)
    res = {
        "otp_sent": True,
        "email": user.email,
        "smtp_configured": smtp_configured(),
        "message": "A new 6-digit verification OTP has been sent to your email.",
    }
    if settings.ENVIRONMENT == "development" and not mail_res.get("sent"):
        res["dev_otp_code"] = otp_code
    return res


@router.post("/login")
def login(payload: LoginRequest, request: Request, db: Session = Depends(get_db)):
    user = db.execute(select(User).where(User.email == payload.email.lower().strip())).scalar_one_or_none()
    if not user or not verify_password(payload.password, user.password_hash):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid email or password.")
    if not user.is_active:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Account is deactivated.")
    if not getattr(user, "email_verified", True):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={
                "error_type": "EMAIL_NOT_VERIFIED",
                "email": user.email,
                "message": "Please verify your registration Email OTP before signing in.",
            },
        )

    if user.role in ("doctor", "admin") and user.mfa_enabled and user.mfa_secret:
        mfa_challenge, _ = create_access_token(
            user_id=user.id, role=user.role, mfa_verified=False, token_type="mfa_challenge", expires_minutes=10
        )
        res = {
            "mfa_required": True,
            "mfa_challenge_token": mfa_challenge,
            "role": user.role,
            "email": user.email,
            "message": "Enter the 6-digit authenticator code to complete sign in.",
        }
        if settings.ENVIRONMENT == "development":
            res["dev_totp_code"] = pyotp.TOTP(user.mfa_secret).now()
        return res

    ip = request.client.host if request.client else None
    token, _ = create_access_token(user_id=user.id, role=user.role, mfa_verified=True)
    record_audit_event(
        db,
        action="USER_LOGIN",
        resource_type="auth_session",
        resource_id=user.id,
        actor_user_id=user.id,
        actor_role=user.role,
        ip_address=ip,
        details={"email": user.email, "mfa_used": False},
    )
    send_login_success_email(user.email, user.full_name, user.role, ip)
    return {"access_token": token, "token_type": "bearer", "mfa_required": False, "user": _serialize_user(user)}


@router.post("/mfa/verify")
def verify_mfa(payload: MfaVerifyRequest, request: Request, db: Session = Depends(get_db)):
    decoded = decode_token(payload.mfa_challenge_token)
    if decoded.get("type") != "mfa_challenge":
        raise HTTPException(status_code=400, detail="Invalid MFA challenge token.")

    user = db.get(User, decoded.get("sub"))
    if not user or not user.mfa_secret:
        raise HTTPException(status_code=401, detail="MFA account not found.")

    ip = request.client.host if request.client else None
    if not verify_mfa_code(user.mfa_secret, payload.code):
        record_audit_event(
            db,
            action="MFA_VERIFICATION_FAILED",
            resource_type="auth_session",
            resource_id=user.id,
            actor_user_id=user.id,
            actor_role=user.role,
            ip_address=ip,
            details={"email": user.email},
        )
        raise HTTPException(status_code=401, detail="Invalid or expired 6-digit authenticator code.")

    token, _ = create_access_token(user_id=user.id, role=user.role, mfa_verified=True)
    record_audit_event(
        db,
        action="USER_LOGIN_MFA_VERIFIED",
        resource_type="auth_session",
        resource_id=user.id,
        actor_user_id=user.id,
        actor_role=user.role,
        ip_address=ip,
        details={"email": user.email, "mfa_used": True},
    )
    send_login_success_email(user.email, user.full_name, user.role, ip)
    return {"access_token": token, "token_type": "bearer", "mfa_required": False, "user": _serialize_user(user)}


@router.get("/me")
def get_me(current_user: User = Depends(get_current_user)):
    return {
        "user": _serialize_user(current_user),
        "hipaa_idle_timeout_minutes": settings.HIPAA_IDLE_TIMEOUT_MINUTES,
        "hipaa_warning_minute": settings.HIPAA_WARNING_MINUTE,
    }


@router.post("/session/keepalive")
def keepalive(request: Request, current_user: User = Depends(get_current_user)):
    jti = getattr(request.state, "session_jti", None)
    if jti:
        touch_session(jti)
    return {"status": "alive", "idle_timeout_minutes": settings.HIPAA_IDLE_TIMEOUT_MINUTES}


@router.post("/logout")
def logout(
    payload: SessionLogoutRequest,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    jti = getattr(request.state, "session_jti", None)
    if jti:
        revoke_session(jti)

    action = "SESSION_TIMEOUT_LOGOUT" if payload.reason == "inactivity_timeout" else "USER_LOGOUT"
    record_audit_event(
        db,
        action=action,
        resource_type="auth_session",
        resource_id=jti or current_user.id,
        actor_user_id=current_user.id,
        actor_role=current_user.role,
        ip_address=request.client.host if request.client else None,
        details={"reason": payload.reason, "email": current_user.email},
    )
    return {"status": "logged_out", "audit_action": action}
