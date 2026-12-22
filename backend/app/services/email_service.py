from email.message import EmailMessage
import smtplib
from app.core.config import settings


def smtp_configured() -> bool:
    return bool((settings.SMTP_HOST or "").strip() and (settings.SMTP_USER or "").strip() and (settings.SMTP_PASSWORD or "").strip())


def send_email(to_email: str, subject: str, body_text: str) -> dict:
    """Sends a real email over SMTP when configured; logs safely in local dev otherwise."""
    if not smtp_configured():
        print(f"[SMTP-DEV-LOG] To: {to_email} | Subject: {subject}\n{body_text}\n")
        return {"sent": False, "mode": "dev_console"}

    msg = EmailMessage()
    msg["From"] = settings.SMTP_FROM_EMAIL or settings.SMTP_USER
    msg["To"] = to_email
    msg["Subject"] = subject
    msg.set_content(body_text)

    try:
        if settings.SMTP_PORT == 465 and not settings.SMTP_USE_TLS:
            with smtplib.SMTP_SSL(settings.SMTP_HOST, settings.SMTP_PORT, timeout=12) as srv:
                srv.login(settings.SMTP_USER, settings.SMTP_PASSWORD)
                srv.send_message(msg)
        else:
            with smtplib.SMTP(settings.SMTP_HOST, settings.SMTP_PORT, timeout=12) as srv:
                srv.ehlo()
                if settings.SMTP_USE_TLS:
                    srv.starttls()
                    srv.ehlo()
                srv.login(settings.SMTP_USER, settings.SMTP_PASSWORD)
                srv.send_message(msg)
        return {"sent": True, "mode": "smtp"}
    except Exception as exc:
        print(f"[SMTP-ERROR] Could not send email to {to_email}: {exc}")
        return {"sent": False, "mode": "smtp_error", "error": str(exc)}


def send_registration_otp_email(to_email: str, full_name: str, otp_code: str, role: str) -> dict:
    subject = "US Telemedicine - Your Verification OTP Code"
    body = "\n".join([
        f"Hello {full_name},",
        "",
        f"Welcome to US Telemedicine ({role.title()} Registration).",
        f"Your 6-digit email verification OTP is: {otp_code}",
        "",
        "This code expires in 10 minutes. Enter it on the verification screen to activate your account.",
        "After verification, always sign in with your email and password.",
        "",
        "US Telemedicine Security Team",
    ])
    return send_email(to_email, subject, body)


def send_login_success_email(to_email: str, full_name: str, role: str, ip_address: str | None = None) -> dict:
    subject = "US Telemedicine - Login Successful"
    body = "\n".join([
        f"Hello {full_name},",
        "",
        f"You have successfully signed in to your US Telemedicine {role} account.",
        f"IP Address: {ip_address or 'Local Session'}",
        "",
        "If this was not you, please sign out and contact the System Administrator immediately.",
        "",
        "US Telemedicine Security Team",
    ])
    return send_email(to_email, subject, body)


def send_ticket_resolved_email(to_email: str, full_name: str, ticket_number: str, resolution: str) -> dict:
    subject = f"US Telemedicine - Support Ticket {ticket_number} Resolved"
    body = "\n".join([
        f"Hello {full_name},",
        "",
        f"Your support ticket ({ticket_number}) has been resolved by the System Administrator.",
        f"Admin Response: {resolution}",
        "",
        "US Telemedicine Support Team",
    ])
    return send_email(to_email, subject, body)
