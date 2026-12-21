import React, { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { ArrowLeft, Check, Eye, EyeOff, KeyRound, MailCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiFetch, ApiError, clearSession, setSession } from '../lib/api';
import { errText, sendFlexible } from '../lib/flex';
import { Btn, C, Field, Input, Notice, SERIF, Select } from '../components/ui/kit';
import { PulseMark } from '../components/fx/Logo';
import { EASE } from '../lib/fx';

const TABS = [
  { value: 'login', label: 'Sign In' },
  { value: 'register_patient', label: 'Patient Registration' },
  { value: 'register_doctor', label: 'Doctor Registration' },
];

const tokenOf = (d) => (d && (d.access_token || d.token || d.jwt)) || null;
const mfaTokenOf = (d) =>
  d && (d.mfa_challenge_token || d.mfa_token || d.mfa_session_token || d.challenge_token || d.temp_token);
const needsMfa = (d) =>
  !!(d && (d.mfa_required || d.requires_mfa || (mfaTokenOf(d) && !tokenOf(d))));

function Stage() {
  const lines = [
    'A doctor licensed in your state.',
    'Secure telehealth records in one place.',
    'Prescriptions signed by a licensed clinician.',
  ];
  const [i, setI] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setI((v) => (v + 1) % lines.length), 3600);
    return () => clearInterval(t);
  }, [lines.length]);

  return (
    <div className="relative hidden overflow-hidden p-12 lg:flex lg:flex-col lg:justify-between" style={{ backgroundColor: C.navy, color: C.frost }}>
      <Link to="/" className="relative inline-flex items-center gap-3" aria-label="US Telemedicine home">
        <PulseMark className="h-10 w-10" />
        <span className="text-[1.3rem] tracking-[-0.02em]" style={{ fontFamily: SERIF }}>US Telemedicine</span>
      </Link>

      <div className="relative">
        <div className="h-[9.5rem] overflow-hidden">
          <AnimatePresence mode="wait">
            <motion.h2
              key={i}
              initial={{ y: 40, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: -30, opacity: 0 }}
              transition={{ duration: 0.7, ease: EASE }}
              className="text-[clamp(2.2rem,3.6vw,3.4rem)] font-light italic leading-[1.06] tracking-[-0.03em]"
              style={{ fontFamily: SERIF }}
            >
              {lines[i]}
            </motion.h2>
          </AnimatePresence>
        </div>
        <div className="mt-8 flex flex-wrap gap-2">
          {['HIPAA session protection', '50 states and D.C.', 'English'].map((t) => (
            <span key={t} className="rounded-full px-4 py-1.5 text-sm" style={{ backgroundColor: 'rgba(238,244,252,0.08)', border: '1px solid rgba(98,167,234,0.35)' }}>
              {t}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

function EmailOtpStep({ email, role, initialDevOtp, onVerified, onBack }) {
  const { completeLogin, portalPathForRole } = useAuth();
  const navigate = useNavigate();
  const [otp, setOtp] = useState(initialDevOtp || '');
  const [devOtp, setDevOtp] = useState(initialDevOtp || '');
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setErr(''); setMsg('');
    try {
      const data = await apiFetch('/auth/verify-email-otp', {
        method: 'POST',
        body: JSON.stringify({ email, otp: otp.trim() }),
      });
      const tok = tokenOf(data);
      if (tok && data.user) {
        completeLogin(tok, data.user);
        setSession(tok, data.user);
        navigate(portalPathForRole(data.user.role), { replace: true });
      } else {
        onVerified(email, data.message || 'Email verified. Please sign in with your email and password.');
      }
    } catch (e2) {
      setErr(errText(e2));
    } finally {
      setBusy(false);
    }
  };

  const resend = async () => {
    setResending(true); setErr(''); setMsg('');
    try {
      const d = await apiFetch('/auth/resend-otp', { method: 'POST', body: JSON.stringify({ email }) });
      if (d.dev_otp_code) {
        setDevOtp(d.dev_otp_code);
        setOtp(d.dev_otp_code);
      }
      setMsg(d.message || 'A new OTP was sent to your email.');
    } catch (e2) {
      setErr(errText(e2));
    } finally {
      setResending(false);
    }
  };

  return (
    <motion.form onSubmit={submit} initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} className="space-y-5">
      <button type="button" onClick={onBack} className="inline-flex items-center gap-2 text-sm text-[#0C1B48]/60 hover:text-[#0C1B48]">
        <ArrowLeft className="h-4 w-4" /> Back
      </button>
      <div>
        <div className="mb-3 grid h-12 w-12 place-items-center rounded-2xl bg-[#62A7EA]/20 text-[#1E4FA8]">
          <MailCheck className="h-6 w-6" />
        </div>
        <h2 className="text-[1.8rem] font-light leading-tight" style={{ fontFamily: SERIF }}>Verify your email OTP</h2>
        <p className="mt-2 text-sm text-[#0C1B48]/65">
          We sent a 6-digit verification code to <strong>{email}</strong> ({role || 'user'}). Enter it below to activate your account.
        </p>
      </div>

      {devOtp ? (
        <Notice tone="warn">
          Local SMTP not set in <code>backend/.env</code> yet — dev OTP code: <strong className="tabular-nums">{devOtp}</strong>
        </Notice>
      ) : null}

      <Field label="6-digit email OTP">
        <Input
          value={otp}
          onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
          inputMode="numeric"
          maxLength={6}
          required
          placeholder="000000"
          className="text-center text-[1.8rem] tracking-[0.45em] tabular-nums"
        />
      </Field>

      <Notice tone="ok">{msg}</Notice>
      <Notice tone="error">{err}</Notice>

      <Btn type="submit" variant="primary" size="lg" loading={busy} disabled={otp.length < 6} className="w-full">
        Verify OTP and continue
      </Btn>
      <div className="text-center">
        <button type="button" disabled={resending} onClick={resend} className="text-sm font-semibold text-[#1E4FA8] hover:underline disabled:opacity-50">
          {resending ? 'Sending new OTP...' : 'Resend verification OTP'}
        </button>
      </div>
    </motion.form>
  );
}

function SignIn({ adminHint, onNotice }) {
  const { completeLogin, portalPathForRole } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [mfa, setMfa] = useState(null);
  const [code, setCode] = useState('');
  const [devCode, setDevCode] = useState('');
  const [pendingOtpEmail, setPendingOtpEmail] = useState(null);

  const finish = async (token, userObj) => {
    if (!token) throw new Error('Sign-in succeeded but no session token was returned.');
    let u = userObj;
    if (!u) {
      setSession(token, null);
      const me = await apiFetch('/auth/me');
      u = (me && me.user) || me;
    }
    completeLogin(token, u);
    navigate(portalPathForRole(u && u.role), { replace: true });
  };

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    onNotice(null);
    setBusy(true);
    try {
      const data = await apiFetch('/auth/login', { method: 'POST', body: JSON.stringify({ email: email.trim(), password }) });
      if (needsMfa(data)) {
        const dev = String((data && (data.dev_totp_code ?? data.totp_dev_code ?? data.dev_code)) || '');
        setMfa({ token: mfaTokenOf(data), email: email.trim() });
        setDevCode(dev);
        setCode(dev);
      } else {
        await finish(tokenOf(data), data && data.user);
      }
    } catch (err) {
      clearSession();
      if (err instanceof ApiError && err.detail && err.detail.error_type === 'EMAIL_NOT_VERIFIED') {
        setPendingOtpEmail(err.detail.email || email.trim());
      } else {
        setError(errText(err));
      }
    } finally {
      setBusy(false);
    }
  };

  const verify = async (e) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const t = mfa.token;
      const data = await sendFlexible('/auth/mfa/verify', 'POST', [
        { mfa_challenge_token: t, code },
        { mfa_token: t, code },
      ]);
      await finish(tokenOf(data), data && data.user);
    } catch (err) {
      clearSession();
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  if (pendingOtpEmail) {
    return (
      <EmailOtpStep
        email={pendingOtpEmail}
        role="account"
        initialDevOtp=""
        onBack={() => setPendingOtpEmail(null)}
        onVerified={(_, m) => {
          setPendingOtpEmail(null);
          onNotice(m);
        }}
      />
    );
  }

  if (mfa) {
    return (
      <motion.form key="mfa" onSubmit={verify} initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} className="space-y-5">
        <button type="button" onClick={() => { setMfa(null); setCode(''); setError(''); }} className="inline-flex items-center gap-2 text-sm text-[#0C1B48]/60 hover:text-[#0C1B48]">
          <ArrowLeft className="h-4 w-4" /> Back
        </button>
        <div>
          <div className="mb-3 grid h-12 w-12 place-items-center rounded-2xl bg-[#62A7EA]/20 text-[#1E4FA8]"><KeyRound className="h-6 w-6" /></div>
          <h2 className="text-[1.9rem] font-light leading-tight" style={{ fontFamily: SERIF }}>Two-step verification</h2>
          <p className="mt-2 text-sm text-[#0C1B48]/65">Enter the 6-digit authenticator code for {mfa.email}.</p>
        </div>
        {devCode ? <Notice tone="warn">Local dev TOTP code: <strong className="tabular-nums">{devCode}</strong></Notice> : null}
        <Field label="Authenticator code">
          <Input value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" autoFocus required maxLength={6} placeholder="000000" className="text-center text-[1.8rem] tracking-[0.5em] tabular-nums" />
        </Field>
        <Notice tone="error">{error}</Notice>
        <Btn type="submit" variant="primary" size="lg" loading={busy} disabled={code.length < 6} className="w-full">Verify and continue</Btn>
      </motion.form>
    );
  }

  return (
    <motion.form key="login" onSubmit={submit} initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} className="space-y-4">
      {adminHint ? <Notice tone="info">System Admin sign-in. Two-step verification is required.</Notice> : null}
      <Field label="Email"><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required placeholder="you@example.com" /></Field>
      <Field label="Password">
        <div className="relative">
          <Input type={show ? 'text' : 'password'} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required placeholder="Your password" className="pr-12" />
          <button type="button" onClick={() => setShow((v) => !v)} aria-label={show ? 'Hide password' : 'Show password'} className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full p-2 text-[#0C1B48]/50 hover:text-[#0C1B48]">
            {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
          </button>
        </div>
      </Field>
      <Notice tone="error">{error}</Notice>
      <Btn type="submit" variant="primary" size="lg" loading={busy} className="w-full">Sign in</Btn>
    </motion.form>
  );
}

function RegisterPatient({ onDone }) {
  const { meta } = useAuth();
  const [f, setF] = useState({ full_name: '', email: '', password: '', phone: '', state: '', dob: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [otpStep, setOtpStep] = useState(null);
  const set = (k) => (e) => setF((p) => ({ ...p, [k]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    if (f.password.length < 8) { setError('Use a password with at least 8 characters.'); return; }
    if (!f.state) { setError('Choose the state where you live.'); return; }
    if (!f.phone.trim()) { setError('Enter your US phone number.'); return; }
    setBusy(true);
    try {
      const data = await apiFetch('/auth/register/patient', {
        method: 'POST',
        body: JSON.stringify({
          full_name: f.full_name.trim(),
          email: f.email.trim(),
          password: f.password,
          phone_us: f.phone.trim(),
          home_state: f.state,
          preferred_language: 'English',
          date_of_birth: f.dob || null,
        }),
      });
      setOtpStep({ email: data.email || f.email.trim(), devOtp: data.dev_otp_code || '' });
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  if (otpStep) {
    return (
      <EmailOtpStep
        email={otpStep.email}
        role="patient"
        initialDevOtp={otpStep.devOtp}
        onBack={() => setOtpStep(null)}
        onVerified={onDone}
      />
    );
  }

  return (
    <motion.form key="rp" onSubmit={submit} initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} className="space-y-4">
      <Field label="Full name"><Input value={f.full_name} onChange={set('full_name')} required autoComplete="name" placeholder="Maria Lopez" /></Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Email"><Input type="email" value={f.email} onChange={set('email')} required autoComplete="email" /></Field>
        <Field label="Password" hint="At least 8 characters"><Input type="password" value={f.password} onChange={set('password')} required autoComplete="new-password" /></Field>
        <Field label="State where you live"><Select value={f.state} onChange={set('state')} required><option value="">Select a state</option>{meta.us_states.map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}</Select></Field>
        <Field label="US phone"><Input type="tel" value={f.phone} onChange={set('phone')} required autoComplete="tel" placeholder="(512) 555-0199" /></Field>
        <Field label="Date of birth (optional)" className="sm:col-span-2"><Input type="date" value={f.dob} onChange={set('dob')} /></Field>
      </div>
      <Notice tone="error">{error}</Notice>
      <Btn type="submit" variant="primary" size="lg" loading={busy} className="w-full">Register and send Email OTP</Btn>
    </motion.form>
  );
}

function RegisterDoctor({ onDone }) {
  const { meta } = useAuth();
  const [f, setF] = useState({ full_name: '', email: '', password: '', phone: '', npi: '', specialty: '', timezone: meta.us_timezones[0], live: meta.default_live_video_fee_usd, express: meta.default_async_express_fee_usd });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [otpStep, setOtpStep] = useState(null);
  const [verifiedDone, setVerifiedDone] = useState(false);
  const set = (k) => (e) => setF((p) => ({ ...p, [k]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    if (!/^\d{10}$/.test(f.npi)) { setError('NPI must be exactly 10 digits.'); return; }
    if (f.password.length < 8) { setError('Use a password with at least 8 characters.'); return; }
    if (!f.phone.trim()) { setError('Enter your US phone number.'); return; }
    setBusy(true);
    try {
      const data = await apiFetch('/auth/register/doctor', {
        method: 'POST',
        body: JSON.stringify({
          full_name: f.full_name.trim(),
          email: f.email.trim(),
          password: f.password,
          phone_us: f.phone.trim(),
          npi_number: f.npi,
          specialty: f.specialty || 'Family Medicine',
          timezone: f.timezone,
          languages_spoken: ['English'],
          live_video_fee_usd: Number(f.live),
          async_express_fee_usd: Number(f.express),
        }),
      });
      setOtpStep({ email: data.email || f.email.trim(), devOtp: data.dev_otp_code || '' });
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  if (verifiedDone) {
    return (
      <div className="rounded-[1.75rem] bg-[#0C1B48] p-8 text-[#EEF4FC]">
        <div className="grid h-14 w-14 place-items-center rounded-full bg-[#F2EA1E] text-[#0C1B48]"><Check className="h-7 w-7" strokeWidth={3} /></div>
        <h2 className="mt-5 text-[1.9rem] font-light leading-tight" style={{ fontFamily: SERIF }}>Email verified — Pending KYC</h2>
        <p className="mt-3 text-[0.95rem] leading-relaxed text-[#EEF4FC]/75">Sign in with your email and password, upload your state medical licenses, and System Admin will verify them.</p>
        <Btn variant="lemon" size="lg" className="mt-6" onClick={() => onDone(f.email.trim(), 'Doctor email verified. Sign in with your email and password.')}>Go to Sign In</Btn>
      </div>
    );
  }

  if (otpStep) {
    return (
      <EmailOtpStep
        email={otpStep.email}
        role="doctor"
        initialDevOtp={otpStep.devOtp}
        onBack={() => setOtpStep(null)}
        onVerified={() => { setOtpStep(null); setVerifiedDone(true); }}
      />
    );
  }

  return (
    <motion.form key="rd" onSubmit={submit} initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} className="space-y-4">
      <Field label="Full name (with credentials)"><Input value={f.full_name} onChange={set('full_name')} required placeholder="Hannah Brooks, MD" /></Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Email"><Input type="email" value={f.email} onChange={set('email')} required autoComplete="email" /></Field>
        <Field label="Password" hint="At least 8 characters"><Input type="password" value={f.password} onChange={set('password')} required autoComplete="new-password" /></Field>
        <Field label="NPI number" hint="10 digits"><Input value={f.npi} onChange={(e) => setF((p) => ({ ...p, npi: e.target.value.replace(/\D/g, '').slice(0, 10) }))} inputMode="numeric" required placeholder="1234567890" className="tabular-nums" /></Field>
        <Field label="Specialty"><Input value={f.specialty} onChange={set('specialty')} list="specialty-list" placeholder="Family Medicine" /><datalist id="specialty-list">{['Family Medicine', 'Internal Medicine', 'Pediatrics', 'Dermatology', 'Urgent Care'].map((s) => <option key={s} value={s} />)}</datalist></Field>
        <Field label="Live video fee (USD)"><Input type="number" min="0" step="1" value={f.live} onChange={set('live')} required /></Field>
        <Field label="Async express fee (USD)"><Input type="number" min="0" step="1" value={f.express} onChange={set('express')} required /></Field>
        <Field label="US phone"><Input type="tel" value={f.phone} onChange={set('phone')} required autoComplete="tel" placeholder="(512) 555-0199" /></Field>
        <Field label="Time zone"><Select value={f.timezone} onChange={set('timezone')}>{meta.us_timezones.map((z) => <option key={z}>{z}</option>)}</Select></Field>
      </div>
      <Notice tone="error">{error}</Notice>
      <Btn type="submit" variant="primary" size="lg" loading={busy} className="w-full">Apply and send Email OTP</Btn>
    </motion.form>
  );
}

export default function AuthPage() {
  const { user, portalPathForRole } = useAuth();
  const [params] = useSearchParams();
  const asTab = (p) => (['register_patient', 'register_doctor'].includes(p) ? p : 'login');
  const [tab, setTab] = useState(asTab(params.get('tab')));
  const [notice, setNotice] = useState(null);
  const timeout = params.get('timeout') === '1';
  const adminHint = params.get('role') === 'admin';

  useEffect(() => { setTab(asTab(params.get('tab'))); }, [params]);
  useEffect(() => { document.title = 'Sign in | US Telemedicine'; }, []);

  if (user) return <Navigate to={portalPathForRole(user.role)} replace />;

  const heading = tab === 'login' ? (adminHint ? 'System Admin sign in' : 'Sign in') : tab === 'register_patient' ? 'Patient registration' : 'Doctor registration';

  return (
    <div className="grid min-h-screen lg:grid-cols-[1.05fr_1fr]" style={{ backgroundColor: C.frost, color: C.navy }}>
      <Stage />
      <div className="relative flex items-start justify-center overflow-y-auto px-5 py-8 sm:px-10 lg:items-center lg:py-12">
        <div className="relative w-full max-w-lg">
          <div className="mb-8 flex items-center justify-between lg:hidden">
            <Link to="/" className="inline-flex items-center gap-2"><PulseMark className="h-9 w-9" /><span className="text-lg" style={{ fontFamily: SERIF }}>US Telemedicine</span></Link>
          </div>
          <div className="mb-6 hidden lg:block"><Link to="/" className="inline-flex items-center gap-2 text-sm text-[#0C1B48]/60 hover:text-[#0C1B48]"><ArrowLeft className="h-4 w-4" /> Back to landing page</Link></div>

          {timeout ? <div className="mb-5"><Notice tone="warn"><strong>Signed out.</strong> Your session ended after 15 minutes of inactivity. Sign in again to continue.</Notice></div> : null}
          {notice ? <div className="mb-5"><Notice tone="ok">{notice}</Notice></div> : null}

          <h1 className="text-[clamp(2.1rem,4.4vw,3.1rem)] font-light leading-[1.04] tracking-[-0.03em]" style={{ fontFamily: SERIF }}>{heading}</h1>

          <div className="mb-7 mt-6 inline-flex max-w-full overflow-x-auto rounded-full bg-[#0C1B48]/8 p-1" role="tablist">
            {TABS.map((t) => {
              const on = tab === t.value;
              return (
                <button key={t.value} type="button" role="tab" aria-selected={on} onClick={() => { setTab(t.value); setNotice(null); }} className="relative whitespace-nowrap rounded-full px-4 py-2.5 text-sm font-semibold transition-colors" style={{ color: on ? C.frost : 'rgba(12,27,72,0.75)' }}>
                  {on ? <motion.span layoutId="auth-tab" className="absolute inset-0 rounded-full" style={{ backgroundColor: C.navy }} transition={{ type: 'spring', stiffness: 400, damping: 32 }} /> : null}
                  <span className="relative">{t.label}</span>
                </button>
              );
            })}
          </div>

          <AnimatePresence mode="wait">
            {tab === 'login' && <SignIn key="login" adminHint={adminHint} onNotice={setNotice} />}
            {tab === 'register_patient' && <RegisterPatient key="rp" onDone={(_, msg) => { setTab('login'); setNotice(msg); }} />}
            {tab === 'register_doctor' && <RegisterDoctor key="rd" onDone={(_, msg) => { setTab('login'); setNotice(msg); }} />}
          </AnimatePresence>

          <p className="mt-8 text-xs leading-relaxed text-[#0C1B48]/55">Sessions sign out automatically after 15 idle minutes.</p>
        </div>
      </div>
    </div>
  );
}
