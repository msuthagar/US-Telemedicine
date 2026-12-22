from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.audit import record_audit_event
from app.core.config import settings
from app.core.security import hash_password
from app.models.clinical import Appointment, DoctorAvailabilitySlot, PatientVitalLog, PaymentTransaction
from app.models.user import DoctorProfile, DoctorStateLicense, PatientProfile, User
from app.services.fhir_video_service import build_video_room_url

SAMPLE_PDF_BYTES = b"%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n"


def _ensure_sample_file(category: str, filename: str) -> str:
    target = settings.UPLOAD_ROOT / category / filename
    target.parent.mkdir(parents=True, exist_ok=True)
    if not target.exists():
        target.write_bytes(SAMPLE_PDF_BYTES)
    return f"{category}/{filename}"


def seed_demo_data(db: Session) -> dict:
    existing_admin = db.execute(select(User).where(User.email == "admin@ustelemed.com")).scalar_one_or_none()
    if existing_admin:
        return {"seeded": False, "message": "Demo data already present."}

    # 1. Admin Account (TOTP MFA Enabled)
    admin = User(
        email="admin@ustelemed.com",
        password_hash=hash_password("Admin@123"),
        role="admin",
        full_name="Claire Vance, MHA",
        phone_us="+1-202-555-0100",
        mfa_secret="JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP",
        mfa_enabled=True,
    )
    db.add(admin)

    # 2. Verified Multi-State Doctor #1 (CA, TX, NY, FL, WA)
    doc1_u = User(
        email="dr.brooks@ustelemed.com",
        password_hash=hash_password("Doctor@123"),
        role="doctor",
        full_name="Dr. Hannah Brooks, MD",
        phone_us="+1-415-555-0142",
        mfa_secret="KRSXG5CTMVRXEZLUKRSXG5CTMVRXEZLU",
        mfa_enabled=True,
    )
    db.add(doc1_u)
    db.flush()

    doc1 = DoctorProfile(
        user_id=doc1_u.id,
        npi_number="1987654321",
        specialty="Family Medicine & Urgent Care",
        bio="Board-certified US Family Physician specializing in rapid everyday care, bilingual Spanish consultations, and evidence-based preventive telehealth.",
        languages_spoken=["English", "Spanish"],
        timezone="America/Los_Angeles",
        live_video_fee_usd=Decimal("69.00"),
        async_express_fee_usd=Decimal("29.00"),
        kyc_status="approved",
    )
    db.add(doc1)
    db.flush()

    for st, lic_no in [("CA", "CA-A148920"), ("TX", "TX-T992310"), ("NY", "NY-318402"), ("FL", "FL-ME152901"), ("WA", "WA-MD609184")]:
        db.add(
            DoctorStateLicense(
                doctor_id=doc1.id,
                state_code=st,
                license_number=lic_no,
                expiration_date=date(2028, 12, 31),
                certificate_file_path=_ensure_sample_file("licenses", f"brooks_{st}.pdf"),
                certificate_original_name=f"MedicalBoard_{st}_{lic_no}.pdf",
                certificate_mime_type="application/pdf",
                verification_status="approved",
                reviewed_by_admin_id=admin.id,
                reviewed_at=datetime.now(timezone.utc),
            )
        )

    # 3. Verified Multi-State Doctor #2 (NY, NJ, IL, TX, CA, DC)
    doc2_u = User(
        email="dr.patel@ustelemed.com",
        password_hash=hash_password("Doctor@123"),
        role="doctor",
        full_name="Dr. Dev Patel, DO",
        phone_us="+1-212-555-0188",
        mfa_secret="MFRGGZDFMZTWQ2LKMFRGGZDFMZTWQ2LK",
        mfa_enabled=True,
    )
    db.add(doc2_u)
    db.flush()

    doc2 = DoctorProfile(
        user_id=doc2_u.id,
        npi_number="1234567890",
        specialty="Internal Medicine & Dermatology",
        bio="Internal Medicine & Outpatient Dermatology specialist focused on skin rashes, allergies, sinus infections, and chronic non-controlled refills.",
        languages_spoken=["English", "Spanish", "Mandarin", "Vietnamese"],
        timezone="America/New_York",
        live_video_fee_usd=Decimal("69.00"),
        async_express_fee_usd=Decimal("29.00"),
        kyc_status="approved",
    )
    db.add(doc2)
    db.flush()

    for st, lic_no in [("NY", "NY-298441"), ("CA", "CA-20A19221"), ("TX", "TX-P88412"), ("IL", "IL-036148201"), ("DC", "DC-MD049210")]:
        db.add(
            DoctorStateLicense(
                doctor_id=doc2.id,
                state_code=st,
                license_number=lic_no,
                expiration_date=date(2029, 6, 30),
                certificate_file_path=_ensure_sample_file("licenses", f"patel_{st}.pdf"),
                certificate_original_name=f"StateLicense_{st}_{lic_no}.pdf",
                certificate_mime_type="application/pdf",
                verification_status="approved",
                reviewed_by_admin_id=admin.id,
                reviewed_at=datetime.now(timezone.utc),
            )
        )

    # 4. Pending KYC Doctor #3 (For Admin Review Demo)
    doc3_u = User(
        email="dr.chen@ustelemed.com",
        password_hash=hash_password("Doctor@123"),
        role="doctor",
        full_name="Dr. Marcus Chen, MD",
        phone_us="+1-512-555-0177",
        mfa_secret="NBSWY3DPFQQHO33SNBSWY3DPFQQHO33S",
        mfa_enabled=True,
    )
    db.add(doc3_u)
    db.flush()

    doc3 = DoctorProfile(
        user_id=doc3_u.id,
        npi_number="1555666777",
        specialty="Urgent Care & Allergies",
        bio="Awaiting multi-state Board credential approval across Texas and Arizona.",
        languages_spoken=["English", "Mandarin", "Tagalog"],
        timezone="America/Chicago",
        live_video_fee_usd=Decimal("69.00"),
        async_express_fee_usd=Decimal("29.00"),
        kyc_status="pending",
    )
    db.add(doc3)
    db.flush()

    for st, lic_no in [("TX", "TX-PENDING-441"), ("AZ", "AZ-PENDING-998")]:
        db.add(
            DoctorStateLicense(
                doctor_id=doc3.id,
                state_code=st,
                license_number=lic_no,
                expiration_date=date(2028, 9, 30),
                certificate_file_path=_ensure_sample_file("licenses", f"chen_{st}.pdf"),
                certificate_original_name=f"BoardCertificate_{st}.pdf",
                certificate_mime_type="application/pdf",
                verification_status="pending",
            )
        )

    # Weekly Availability Slots for Verified Doctors
    for doc in (doc1, doc2):
        for dow in range(0, 7):
            db.add(
                DoctorAvailabilitySlot(
                    doctor_id=doc.id,
                    day_of_week=dow,
                    start_time_local="08:00",
                    end_time_local="19:00",
                    slot_duration_minutes=30,
                    timezone=doc.timezone,
                )
            )

    # 5. Patient #1 (Commercial Insurance — Spanish/English Bilingual, Penicillin Allergy)
    pat1_u = User(
        email="patient@ustelemed.com",
        password_hash=hash_password("Patient@123"),
        role="patient",
        full_name="Elena Martinez",
        phone_us="+1-512-555-0192",
        mfa_enabled=False,
    )
    db.add(pat1_u)
    db.flush()

    pat1 = PatientProfile(
        user_id=pat1_u.id,
        date_of_birth=date(1993, 4, 18),
        height_inches=64.0,
        weight_lbs=136.0,
        allergies="Penicillin",
        current_medications="Lisinopril 10mg daily",
        preferred_language="Spanish",
        home_state="TX",
        preferred_pharmacy_name="CVS Pharmacy #7182",
        preferred_pharmacy_address="2927 Guadalupe St, Austin, TX 78705",
        preferred_pharmacy_ncpdp_id="4519821",
        insurance_plan_type="commercial",
        insurance_provider="BlueCross BlueShield of Texas",
        insurance_member_id_masked="XXXX-XXXX-8421",
        insurance_group_number="GRP-TX-9021",
        insurance_copay_usd=Decimal("25.00"),
        insurance_card_path=_ensure_sample_file("insurance", "elena_bcbs_tx.pdf"),
        insurance_card_original_name="BCBS_TX_Card_Elena.pdf",
        insurance_verification_status="pending",
    )
    db.add(pat1)

    # 6. Patient #2 (Medicaid Plan — Legally Exempt from Self-Pay No-Show Fees)
    pat2_u = User(
        email="medicaid@ustelemed.com",
        password_hash=hash_password("Patient@123"),
        role="patient",
        full_name="Jordan Alvarez",
        phone_us="+1-415-555-0133",
        mfa_enabled=False,
    )
    db.add(pat2_u)
    db.flush()

    pat2 = PatientProfile(
        user_id=pat2_u.id,
        date_of_birth=date(1989, 11, 2),
        height_inches=70.0,
        weight_lbs=178.0,
        allergies="Sulfa",
        current_medications="None reported",
        preferred_language="English",
        home_state="CA",
        preferred_pharmacy_name="Walgreens #04112",
        preferred_pharmacy_address="498 Castro St, San Francisco, CA 94114",
        preferred_pharmacy_ncpdp_id="0548291",
        insurance_plan_type="medicaid",
        insurance_provider="Medi-Cal Managed Care",
        insurance_member_id_masked="XXXX-XXXX-3109",
        insurance_copay_usd=Decimal("0.00"),
        insurance_card_path=_ensure_sample_file("insurance", "jordan_medical_ca.pdf"),
        insurance_card_original_name="MediCal_Card_Jordan.pdf",
        insurance_verification_status="approved",
    )
    db.add(pat2)
    db.flush()

    # 7. Seed One Live Video Appointment starting right now (for immediate Waiting Room & Consultation Room demo!)
    now = datetime.now(timezone.utc)
    appt = Appointment(
        patient_id=pat1.id,
        doctor_id=doc1.id,
        visit_type="live_video",
        status="scheduled",
        patient_physical_state="TX",
        patient_timezone="America/Chicago",
        scheduled_start_utc=now,
        scheduled_end_utc=now + timedelta(minutes=30),
        condition_category="Urinary Tract Infection (UTI)",
        chief_complaint="Burning sensation during urination for 2 days, mild lower discomfort, no fever.",
        preferred_language="Spanish",
        ai_previsit_brief_en=(
            "PRE-VISIT ENGLISH CLINICAL BRIEF (Spanish Patient)\n"
            "• Category: Urinary Tract Infection (UTI)\n"
            "• Reported Symptoms: Dysuria x48h, mild suprapubic pressure, afebrile, no flank pain.\n"
            "• Allergies: Penicillin | Active Meds: Lisinopril 10mg | Red-Flag 911/988 Screen: Negative"
        ),
        payment_method="stripe_card",
        payment_status="paid",
        amount_paid_usd=Decimal("69.00"),
    )
    db.add(appt)
    db.flush()
    appt.video_room_url = build_video_room_url(appt.id)

    db.add(
        PaymentTransaction(
            appointment_id=appt.id,
            patient_id=pat1.id,
            doctor_id=doc1.id,
            payment_method="stripe_card",
            gross_amount_usd=Decimal("69.00"),
            platform_commission_usd=Decimal("10.35"),
            doctor_payout_usd=Decimal("58.65"),
            status="paid",
            stripe_payment_intent_id="pi_us_demo_seed01",
            insurance_claim_eligible=True,
        )
    )

    db.add(
        PatientVitalLog(
            patient_id=pat1.id,
            appointment_id=appt.id,
            systolic_bp=122,
            diastolic_bp=78,
            temperature_f=98.6,
            blood_sugar_mg_dl=96,
            pain_level_1_10=3,
            symptoms_note="Mild discomfort, hydrating well.",
            day3_checkin_prompt="Day-3 Recovery Check-In: How are your symptoms responding since your visit?",
            day3_ai_assessment="RECOVERY ON TRACK: Vitals are within expected outpatient recovery range.",
            doctor_flagged=False,
        )
    )

    record_audit_event(
        db,
        action="SYSTEM_DEMO_SEEDED",
        resource_type="system",
        actor_role="system",
        details={"doctors": 3, "patients": 2, "appointments": 1},
        commit=False,
    )
    db.commit()
    return {"seeded": True, "message": "US Telemedicine local demo data seeded."}


def _create_readable_pdf(category: str, filename: str, heading: str, lines: list[str]) -> str:
    target = settings.UPLOAD_ROOT / category / filename
    target.parent.mkdir(parents=True, exist_ok=True)
    if not target.exists():
        try:
            from reportlab.lib.pagesizes import letter
            from reportlab.pdfgen import canvas

            c = canvas.Canvas(str(target), pagesize=letter)
            c.setFont("Helvetica-Bold", 16)
            c.drawString(56, 740, "US Telemedicine — Clinical Document")
            c.setFont("Helvetica-Bold", 12)
            c.drawString(56, 712, heading)
            c.setFont("Helvetica", 10)
            y = 684
            for ln in lines:
                c.drawString(56, y, ln)
                y -= 18
            c.save()
        except Exception:
            target.write_bytes(SAMPLE_PDF_BYTES)
    return f"{category}/{filename}"


def ensure_v2_demo_data(db: Session) -> dict:
    """Idempotently ensures Past & Present appointments, patient documents, signed prescriptions, and Retell AI calls exist."""
    from app.models.clinical import ClinicalNote, PatientLabReport, Prescription, RetellCallLog
    from app.services.erx_service import ERxServiceAdapter

    pat_u = db.execute(select(User).where(User.email == "patient@ustelemed.com")).scalar_one_or_none()
    if not pat_u:
        return {"updated": False}
    pat = db.execute(select(PatientProfile).where(PatientProfile.user_id == pat_u.id)).scalar_one_or_none()
    doc1_u = db.execute(select(User).where(User.email == "dr.brooks@ustelemed.com")).scalar_one_or_none()
    doc2_u = db.execute(select(User).where(User.email == "dr.patel@ustelemed.com")).scalar_one_or_none()
    if not pat or not doc1_u or not doc2_u:
        return {"updated": False}
    doc1 = db.execute(select(DoctorProfile).where(DoctorProfile.user_id == doc1_u.id)).scalar_one_or_none()
    doc2 = db.execute(select(DoctorProfile).where(DoctorProfile.user_id == doc2_u.id)).scalar_one_or_none()

    now = datetime.now(timezone.utc)
    erx = ERxServiceAdapter()
    changed = False

    # Ensure existing present appointment has an attached lab report
    active_appt = db.execute(
        select(Appointment).where(
            Appointment.patient_id == pat.id,
            Appointment.status.in_(["scheduled", "waiting", "in_progress"]),
        ).order_by(Appointment.created_at.desc())
    ).scalars().first()

    if active_appt:
        existing_doc = db.execute(
            select(PatientLabReport).where(PatientLabReport.appointment_id == active_appt.id)
        ).scalars().first()
        if not existing_doc:
            rel = _create_readable_pdf(
                "labs",
                "elena_quest_urinalysis.pdf",
                "Lab Report — Urinalysis Panel (Quest Diagnostics)",
                [
                    "Patient: Elena Martinez (DOB: 1993-04-18)",
                    "Test: Routine Urinalysis & Culture Screen",
                    "Leukocyte Esterase: Positive (1+)",
                    "Nitrite: Positive | Glucose: Negative | Ketones: Negative",
                    "Notes: Submitted by patient prior to live video consultation.",
                ],
            )
            db.add(
                PatientLabReport(
                    patient_id=pat.id,
                    appointment_id=active_appt.id,
                    title="Urinalysis Panel (Quest Diagnostics)",
                    document_type="Lab Report",
                    file_path=rel,
                    original_filename="Quest_Urinalysis_Elena.pdf",
                    mime_type="application/pdf",
                    ai_disclosure_badge="Patient Uploaded Medical Document",
                )
            )
            changed = True

    # Ensure 2 Past Completed appointments exist for Visit History Table demo
    past_appts = db.execute(
        select(Appointment).where(Appointment.patient_id == pat.id, Appointment.status == "completed")
    ).scalars().all()

    if len(past_appts) < 2 and doc1 and doc2:
        # Past Visit 1: 14 days ago with Dr. Dev Patel, DO (Allergies & Sinus)
        p1_start = now - timedelta(days=14, hours=2)
        p1 = Appointment(
            patient_id=pat.id,
            doctor_id=doc2.id,
            visit_type="live_video",
            status="completed",
            patient_physical_state="TX",
            patient_timezone="America/Chicago",
            scheduled_start_utc=p1_start,
            scheduled_end_utc=p1_start + timedelta(minutes=30),
            condition_category="Allergies & Sinus",
            chief_complaint="Persistent nasal congestion, facial sinus pressure, and itchy eyes for 5 days.",
            preferred_language="Spanish",
            payment_method="stripe_card",
            payment_status="paid",
            amount_paid_usd=Decimal("69.00"),
            created_at=p1_start - timedelta(hours=3),
        )
        db.add(p1)
        db.flush()

        db.add(
            ClinicalNote(
                appointment_id=p1.id,
                doctor_id=doc2.id,
                subjective="5-day history of seasonal allergic rhinitis with mild maxillary sinus pressure; afebrile.",
                objective="Alert, clear speech via HD video, mild nasal congestion, no respiratory distress.",
                assessment="Acute seasonal allergic rhinitis / mild viral sinus congestion (J30.9).",
                plan="Start daily second-generation antihistamine and intranasal corticosteroid spray; saline rinse as needed.",
                icd10_codes=[{"code": "J30.9", "description": "Allergic rhinitis, unspecified"}],
                patient_instructions_en="Take Cetirizine 10 mg once daily in the evening and use Fluticasone nasal spray 1 spray per nostril each morning for 14 days.",
                ai_generated=False,
                ai_reviewed_by=doc2_u.id,
                reviewed_at=p1_start + timedelta(minutes=25),
            )
        )

        scan_rel = _create_readable_pdf(
            "labs",
            "elena_sinus_scan_report.pdf",
            "Scan Report — Outpatient Sinus Evaluation",
            [
                "Patient: Elena Martinez (DOB: 1993-04-18)",
                "Exam: Prior Paranasal Sinus Imaging Summary",
                "Findings: Mild mucosal thickening in bilateral maxillary sinuses. No air-fluid levels.",
                "Impression: Consistent with seasonal allergic rhinitis.",
            ],
        )
        db.add(
            PatientLabReport(
                patient_id=pat.id,
                appointment_id=p1.id,
                title="Sinus Scan Summary Report",
                document_type="Scan Report",
                file_path=scan_rel,
                original_filename="Sinus_Scan_Summary_Elena.pdf",
                mime_type="application/pdf",
                ai_disclosure_badge="Patient Uploaded Medical Document",
            )
        )

        rx1 = Prescription(
            appointment_id=p1.id,
            patient_id=pat.id,
            doctor_id=doc2.id,
            status="sent_erx",
            visible_to_patient=True,
            medication_name="Cetirizine HCl (Zyrtec Generic)",
            generic_name="Cetirizine HCl",
            dosage="10 mg tablet",
            frequency="Once daily in the evening",
            duration_days=14,
            quantity=14,
            refills=1,
            pharmacy_name=pat.preferred_pharmacy_name,
            pharmacy_address=pat.preferred_pharmacy_address,
            pharmacy_ncpdp_id=pat.preferred_pharmacy_ncpdp_id,
            instructions_en="Take 1 tablet by mouth once daily in the evening with water.",
            ai_draft_reviewed_by=doc2_u.id,
            reviewed_at=p1_start + timedelta(minutes=26),
        )
        db.add(rx1)
        db.flush()
        erx1 = erx.transmit_erx(
            prescription_id=rx1.id,
            patient_name=pat_u.full_name,
            patient_dob=str(pat.date_of_birth),
            patient_allergies=pat.allergies,
            patient_state="TX",
            doctor_name=doc2_u.full_name,
            doctor_npi=doc2.npi_number,
            doctor_state_license="TX-P88412",
            pharmacy_name=pat.preferred_pharmacy_name or "CVS Pharmacy #7182",
            pharmacy_address=pat.preferred_pharmacy_address or "Austin, TX",
            pharmacy_ncpdp_id=pat.preferred_pharmacy_ncpdp_id or "4519821",
            medication_name=rx1.medication_name,
            generic_name=rx1.generic_name,
            dosage=rx1.dosage,
            frequency=rx1.frequency,
            duration_days=rx1.duration_days,
            quantity=rx1.quantity,
            refills=rx1.refills,
            instructions_en=rx1.instructions_en,
            instructions_translated=None,
            reviewed_by_id=doc2_u.id,
            reviewed_at=p1_start + timedelta(minutes=26),
        )
        rx1.erx_reference_id = erx1["erx_reference_id"]
        rx1.erx_pdf_path = erx1["erx_pdf_path"]

        # Past Visit 2: 42 days ago with Dr. Hannah Brooks, MD (Cold & Flu)
        p2_start = now - timedelta(days=42, hours=4)
        p2 = Appointment(
            patient_id=pat.id,
            doctor_id=doc1.id,
            visit_type="async_express",
            status="completed",
            patient_physical_state="TX",
            patient_timezone="America/Chicago",
            scheduled_start_utc=p2_start,
            scheduled_end_utc=p2_start + timedelta(minutes=30),
            condition_category="Cold & Flu",
            chief_complaint="Dry cough and mild sore throat for 3 days, no fever or shortness of breath.",
            preferred_language="Spanish",
            payment_method="stripe_card",
            payment_status="paid",
            amount_paid_usd=Decimal("29.00"),
            created_at=p2_start - timedelta(hours=1),
        )
        db.add(p2)
        db.flush()

        db.add(
            ClinicalNote(
                appointment_id=p2.id,
                doctor_id=doc1.id,
                subjective="3-day dry cough and mild throat irritation; negative fever, normal breathing.",
                objective="Reviewed patient history, prior chest X-ray, and old prescription record.",
                assessment="Acute viral upper respiratory tract infection (J06.9).",
                plan="Supportive hydration, warm salt-water gargles, and short-course cough suppressant.",
                icd10_codes=[{"code": "J06.9", "description": "Acute upper respiratory infection, unspecified"}],
                patient_instructions_en="Take Benzonatate 100 mg capsule up to 3 times daily as needed for cough. Swallow whole; do not chew.",
                ai_generated=False,
                ai_reviewed_by=doc1_u.id,
                reviewed_at=p2_start + timedelta(minutes=40),
            )
        )

        xray_rel = _create_readable_pdf(
            "labs",
            "elena_chest_xray.pdf",
            "X-Ray Report — Prior Chest Radiograph (PA & Lateral)",
            [
                "Patient: Elena Martinez (DOB: 1993-04-18)",
                "Study: 2-View Chest X-Ray",
                "Findings: Lungs are clear without consolidation, effusion, or pneumothorax.",
                "Cardiomediastinal silhouette within normal limits. Impression: Normal chest X-ray.",
            ],
        )
        old_rx_rel = _create_readable_pdf(
            "labs",
            "elena_old_prescription.pdf",
            "Old Prescription Record — Primary Care Clinic",
            [
                "Patient: Elena Martinez",
                "Previous Maintenance Medication: Lisinopril 10 mg Oral Tablet — Take 1 tablet daily",
                "Known Allergy: Penicillin (Rash)",
            ],
        )
        db.add(
            PatientLabReport(
                patient_id=pat.id,
                appointment_id=p2.id,
                title="Prior Chest X-Ray Report",
                document_type="X-Ray",
                file_path=xray_rel,
                original_filename="Chest_XRay_Elena.pdf",
                mime_type="application/pdf",
                ai_disclosure_badge="Patient Uploaded Medical Document",
            )
        )
        db.add(
            PatientLabReport(
                patient_id=pat.id,
                appointment_id=p2.id,
                title="Previous Maintenance Prescription",
                document_type="Old Prescription",
                file_path=old_rx_rel,
                original_filename="Old_Prescription_Elena.pdf",
                mime_type="application/pdf",
                ai_disclosure_badge="Patient Uploaded Medical Document",
            )
        )

        rx2 = Prescription(
            appointment_id=p2.id,
            patient_id=pat.id,
            doctor_id=doc1.id,
            status="sent_erx",
            visible_to_patient=True,
            medication_name="Benzonatate (Tessalon Perles)",
            generic_name="Benzonatate",
            dosage="100 mg capsule",
            frequency="Three times daily as needed for cough",
            duration_days=7,
            quantity=21,
            refills=0,
            pharmacy_name=pat.preferred_pharmacy_name,
            pharmacy_address=pat.preferred_pharmacy_address,
            pharmacy_ncpdp_id=pat.preferred_pharmacy_ncpdp_id,
            instructions_en="Swallow capsule whole; do not crush or chew. Take up to 3 times daily as needed.",
            ai_draft_reviewed_by=doc1_u.id,
            reviewed_at=p2_start + timedelta(minutes=42),
        )
        db.add(rx2)
        db.flush()
        erx2 = erx.transmit_erx(
            prescription_id=rx2.id,
            patient_name=pat_u.full_name,
            patient_dob=str(pat.date_of_birth),
            patient_allergies=pat.allergies,
            patient_state="TX",
            doctor_name=doc1_u.full_name,
            doctor_npi=doc1.npi_number,
            doctor_state_license="TX-T992310",
            pharmacy_name=pat.preferred_pharmacy_name or "CVS Pharmacy #7182",
            pharmacy_address=pat.preferred_pharmacy_address or "Austin, TX",
            pharmacy_ncpdp_id=pat.preferred_pharmacy_ncpdp_id or "4519821",
            medication_name=rx2.medication_name,
            generic_name=rx2.generic_name,
            dosage=rx2.dosage,
            frequency=rx2.frequency,
            duration_days=rx2.duration_days,
            quantity=rx2.quantity,
            refills=rx2.refills,
            instructions_en=rx2.instructions_en,
            instructions_translated=None,
            reviewed_by_id=doc1_u.id,
            reviewed_at=p2_start + timedelta(minutes=42),
        )
        rx2.erx_reference_id = erx2["erx_reference_id"]
        rx2.erx_pdf_path = erx2["erx_pdf_path"]
        changed = True

    # Ensure Retell AI demo call logs exist for Doctor Portal
    existing_calls = db.execute(select(RetellCallLog)).scalars().all()
    if not existing_calls:
        db.add(
            RetellCallLog(
                retell_call_id="retell_demo_elena_01",
                patient_id=pat.id,
                doctor_id=doc1.id if doc1 else None,
                call_type="web_call",
                status="completed",
                caller_name="Elena Martinez",
                caller_phone="+1-512-555-0192",
                patient_state="TX",
                requested_specialty="Family Medicine & Urgent Care",
                requested_condition="Urinary Tract Infection (UTI)",
                preferred_time_note="Today afternoon (CST)",
                call_summary="Elena Martinez called US Telemedicine Clinic via Retell AI reception requesting a same-day Texas video consultation for 2-day UTI symptoms. Confirmed no fever and Penicillin allergy on file.",
                transcript=chr(10).join([
                    "Retell AI Receptionist: Hello! Thank you for calling US Telemedicine Clinic. How can I assist you today?",
                    "Patient (Jordan Alvarez): Hi, I'm in California and want to schedule a doctor visit for a mild itchy rash on my arm.",
                    "Retell AI Receptionist: Got it. I have logged your request for Internal Medicine & Dermatology tomorrow morning and alerted the doctor.",
                ]),
                extracted_data={
                    "patient_state": "CA",
                    "requested_specialty": "Internal Medicine & Dermatology",
                    "requested_condition": "Skin Rashes & Dermatology",
                    "preferred_time_note": "Tomorrow morning (PST)",
                },
                duration_seconds=52,
                reviewed_by_doctor=True,
                reviewed_at=now - timedelta(hours=5),
                created_at=now - timedelta(hours=6),
            )
        )
        changed = True

    # Ensure Retell demo calls carry cost_usd & seed one sample doctor support ticket
    from app.models.clinical import SupportTicket
    for rc in db.execute(select(RetellCallLog)).scalars().all():
        if float(getattr(rc, "cost_usd", 0) or 0) <= 0:
            rc.cost_usd = Decimal(str(round(max(0.05, ((rc.duration_seconds or 60) / 60.0) * 0.12), 4)))
            changed = True

    if not db.execute(select(SupportTicket)).scalars().first() and doc1_u:
        db.add(
            SupportTicket(
                ticket_number="TKT-DEMO01",
                raised_by_user_id=doc1_u.id,
                raised_by_role="doctor",
                raised_by_name=doc1_u.full_name,
                raised_by_email=doc1_u.email,
                subject="Slot visibility check for Texas afternoon appointments",
                category="Scheduling",
                description="Please confirm that afternoon CST live video slots appear correctly for Texas patients.",
                status="open",
                created_at=now - timedelta(hours=3),
            )
        )
        changed = True

    if changed:
        db.commit()
    return {"updated": changed}
