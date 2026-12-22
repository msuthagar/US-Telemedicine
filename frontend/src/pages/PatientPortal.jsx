import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  CalendarClock, CheckCircle2, ClipboardList, Clock, CreditCard, Download, Eye,
  FileJson, FileText, FolderOpen, Languages, MessageSquare, Mic, MicOff, PhoneCall,
  PhoneOff, Pill, Plus, Send, ShieldCheck, Stethoscope, Upload, User, Video, Volume2, VolumeX, X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { RetellWebClient } from 'retell-client-js-sdk';
import { apiFetch, ApiError } from '../lib/api';
import { errText, fmtWhen, humanize, nameOf, pickList, saveBlob } from '../lib/flex';
import PortalShell from '../components/PortalShell';
import {
  Btn, C, Card, Chip, Empty, Field, Input, Notice, Pretty, Reveal, SectionHead, Seg, SERIF, Select, Spinner, Textarea,
} from '../components/ui/kit';
import { EASE } from '../lib/fx';

const TABS = [
  {
    id: 'book',
    label: 'Find a doctor',
    short: 'Book',
    icon: Stethoscope,
    heading: 'Find a licensed doctor',
    subtitle: 'Filter verified US doctors by your state and specialty, then book directly from the table or call our clinic reception line.',
  },
  {
    id: 'visits',
    label: 'My visits and records',
    short: 'Visits',
    icon: CalendarClock,
    heading: 'Appointments and health records',
    subtitle: 'Track your present and past visits in one clean table. Click any appointment to view health details, attached reports, and prescribed tablets.',
  },
  {
    id: 'profile',
    label: 'Profile, pharmacy and ID',
    short: 'Profile',
    icon: User,
    heading: 'Your profile and pharmacy',
    subtitle: 'Keep your preferred US pharmacy, allergies, health insurance card, and photo ID up to date.',
  },
];

const DOC_TYPES = ['Old Prescription', 'X-Ray', 'Scan Report', 'Lab Report', 'Medical Record'];

const dId = (d) => d.doctor_id ?? d.id;
const apptId = (a) => a.appointment_id ?? a.id;
const apptWhen = (a) => a.scheduled_start_utc ?? a.scheduled_start ?? a.scheduled_at ?? a.start_time ?? a.created_at;
const isPastVisit = (a) => /complet|cancel|no_show/i.test(String(a.status || ''));
const isAsyncVisit = (a) => /async/i.test(String(a.visit_type || ''));
const statusTone = (s) => {
  const t = String(s || '').toLowerCase();
  if (t.includes('no_show') || t.includes('cancel')) return 'coral';
  if (t.includes('complet')) return 'glacier';
  return 'lemon';
};

function normSlots(list, tz) {
  return (list || [])
    .map((s) => {
      const iso = typeof s === 'string' ? s : s.start_utc ?? s.start_time ?? s.slot_start ?? s.datetime ?? s.iso;
      const label = typeof s === 'object' && s.label ? s.label : fmtWhen(iso, tz);
      return iso ? { iso, label } : null;
    })
    .filter(Boolean);
}

async function openFileInNewTab(path, filename) {
  const blob = await apiFetch(path, { responseType: 'blob' });
  const url = URL.createObjectURL(blob);
  const w = window.open(url, '_blank', 'noopener,noreferrer');
  if (!w) saveBlob(blob, filename || 'document.pdf');
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/* ----------------------------------------------------- MODAL SHELL */

function Modal({ open, onClose, title, subtitle, maxWidth = 'max-w-3xl', children }) {
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-[100] flex items-center justify-center bg-[#060D2A]/70 p-4 "
          onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
        >
          <motion.div
            initial={{ opacity: 0, y: 24, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 12, scale: 0.98 }}
            transition={{ duration: 0.28, ease: EASE }}
            className={`relative flex max-h-[90vh] w-full ${maxWidth} flex-col overflow-hidden rounded-[2rem] border border-[#0C1B48]/15 bg-[#EEF4FC] text-[#0C1B48] shadow-[0_30px_90px_-20px_rgba(6,13,42,0.65)]`}
          >
            <div className="flex items-start justify-between gap-4 border-b border-[#0C1B48]/10 bg-white px-6 py-5">
              <div>
                <h2 className="text-[1.6rem] font-light leading-tight tracking-[-0.02em]" style={{ fontFamily: SERIF }}>{title}</h2>
                {subtitle ? <p className="mt-1 text-sm text-[#0C1B48]/60">{subtitle}</p> : null}
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close modal"
                className="grid h-10 w-10 shrink-0 place-items-center rounded-full border border-[#0C1B48]/15 bg-[#EEF4FC] text-[#0C1B48] transition-colors hover:bg-[#0C1B48] hover:text-[#EEF4FC]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="overflow-y-auto p-6">{children}</div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/* ------------------------------------------- RETELL AI CLINIC CALL */

function RetellCallModal({ open, onClose, defaultState, tz = 'America/Chicago', onBooked }) {
  const { meta, setRedFlagAlert } = useAuth();
  const [phase, setPhase] = useState('idle'); // idle | calling | ended
  const [logId, setLogId] = useState(null);
  const [callMode, setCallMode] = useState('voice_reception'); // live | voice_reception
  const [seconds, setSeconds] = useState(0);
  const [muted, setMuted] = useState(false);
  const [listening, setListening] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [liveCaption, setLiveCaption] = useState('');
  const [micSupported, setMicSupported] = useState(true);
  const [stateCode, setStateCode] = useState(defaultState || 'TX');
  const [transcript, setTranscript] = useState([]);
  const [bookedAppt, setBookedAppt] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const retellClientRef = useRef(null);
  const recogRef = useRef(null);
  const mutedRef = useRef(false);
  const phaseRef = useRef('idle');
  const logIdRef = useRef(null);
  const transcriptRef = useRef([]);
  const secondsRef = useRef(0);

  useEffect(() => { mutedRef.current = muted; }, [muted]);
  useEffect(() => { phaseRef.current = phase; }, [phase]);
  useEffect(() => { logIdRef.current = logId; }, [logId]);
  useEffect(() => { transcriptRef.current = transcript; }, [transcript]);
  useEffect(() => { secondsRef.current = seconds; }, [seconds]);
  useEffect(() => { if (defaultState) setStateCode(defaultState); }, [defaultState]);

  useEffect(() => {
    if (phase !== 'calling') return undefined;
    const t = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [phase]);

  const stopAudioAndMic = useCallback(() => {
    if (retellClientRef.current) {
      try { retellClientRef.current.stopCall(); } catch {}
      retellClientRef.current = null;
    }
    if (recogRef.current) {
      try { recogRef.current.onend = null; recogRef.current.stop(); } catch {}
      recogRef.current = null;
    }
    setListening(false);
    setSpeaking(false);
    if (typeof window !== 'undefined' && window.speechSynthesis) {
      try { window.speechSynthesis.cancel(); } catch {}
    }
  }, []);

  const finalizeCallOnBackend = useCallback(async () => {
    if (!logIdRef.current) { setPhase('ended'); return; }
    setBusy(true);
    try {
      const fullTranscript = transcriptRef.current.map((m) => `${m.speaker}: ${m.text}`).join(String.fromCharCode(10));
      const res = await apiFetch(`/retell/calls/${logIdRef.current}/complete`, {
        method: 'POST',
        body: JSON.stringify({
          patient_state: stateCode,
          transcript: fullTranscript,
          duration_seconds: Math.max(secondsRef.current, 5),
        }),
      });
      if (res?.booked_appointment) {
        setBookedAppt(res.booked_appointment);
      }
      setPhase('ended');
    } catch (e) {
      setErr(errText(e));
      setPhase('ended');
    } finally {
      setBusy(false);
    }
  }, [stateCode]);

  const speakOutRef = useRef(null);

  const startMicListener = useCallback(() => {
    if (typeof window === 'undefined' || mutedRef.current || phaseRef.current !== 'calling') return;
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { setMicSupported(false); return; }
    setMicSupported(true);
    try {
      if (recogRef.current) {
        try { recogRef.current.onend = null; recogRef.current.stop(); } catch {}
      }
      const r = new SR();
      r.lang = 'en-US';
      r.continuous = false;
      r.interimResults = true;
      r.onstart = () => setListening(true);
      r.onresult = async (ev) => {
        let interim = '';
        let finalText = '';
        for (let i = ev.resultIndex; i < ev.results.length; i++) {
          const piece = ev.results[i][0].transcript;
          if (ev.results[i].isFinal) finalText += piece;
          else interim += piece;
        }
        if (interim) setLiveCaption(interim);
        if (finalText.trim() && logIdRef.current) {
          const spoken = finalText.trim();
          setLiveCaption('');
          setListening(false);
          setThinking(true);
          setErr('');
          const nextHist = [...transcriptRef.current, { speaker: 'Patient', text: spoken }];
          setTranscript(nextHist);
          try {
            const turn = await apiFetch(`/retell/calls/${logIdRef.current}/turn`, {
              method: 'POST',
              body: JSON.stringify({
                spoken_text: spoken,
                patient_state: stateCode,
                patient_timezone: tz,
                history: nextHist,
              }),
            });
            const replyText = turn.reply || 'Thank you, I have noted that.';
            setTranscript((prev) => [...prev, { speaker: 'Clara (Clinic Reception)', text: replyText }]);
            if (turn.booked && turn.appointment) {
              setBookedAppt(turn.appointment);
            }
            if (speakOutRef.current) speakOutRef.current(replyText);
          } catch (e2) {
            if (e2 instanceof ApiError && e2.detail && e2.detail.red_flag) {
              setRedFlagAlert(e2.detail.red_flag);
            }
            setErr(errText(e2));
          } finally {
            setThinking(false);
          }
        }
      };
      r.onerror = () => { setListening(false); };
      r.onend = () => {
        setListening(false);
        if (phaseRef.current === 'calling' && !mutedRef.current && !window.speechSynthesis?.speaking) {
          setTimeout(() => {
            if (phaseRef.current === 'calling' && !mutedRef.current) startMicListener();
          }, 600);
        }
      };
      recogRef.current = r;
      r.start();
    } catch {
      setListening(false);
    }
  }, [stateCode, tz, setRedFlagAlert]);

  const speakOut = useCallback((txt) => {
    if (typeof window === 'undefined' || !window.speechSynthesis) {
      startMicListener();
      return;
    }
    try {
      if (recogRef.current) {
        try { recogRef.current.onend = null; recogRef.current.stop(); } catch {}
      }
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(txt);
      u.rate = 1.0;
      u.onstart = () => setSpeaking(true);
      u.onend = () => {
        setSpeaking(false);
        if (phaseRef.current === 'calling' && !mutedRef.current) startMicListener();
      };
      u.onerror = () => {
        setSpeaking(false);
        if (phaseRef.current === 'calling' && !mutedRef.current) startMicListener();
      };
      window.speechSynthesis.speak(u);
    } catch {
      setSpeaking(false);
    }
  }, [startMicListener]);

  useEffect(() => { speakOutRef.current = speakOut; }, [speakOut]);

  const startCall = async () => {
    setBusy(true); setErr(''); setSeconds(0); setMuted(false); setLiveCaption(''); setBookedAppt(null);
    try {
      const res = await apiFetch('/retell/web-call', {
        method: 'POST',
        body: JSON.stringify({ state_code: stateCode, requested_specialty: 'General Telehealth' }),
      });
      setLogId(res.log_id);
      logIdRef.current = res.log_id;
      const first = [{ speaker: 'Clara (Clinic Reception)', text: res.greeting }];
      setTranscript(first);
      transcriptRef.current = first;

      if (res.mode === 'live' && res.access_token) {
        setCallMode('live');
        const client = new RetellWebClient();
        retellClientRef.current = client;

        client.on('call_started', () => {
          setListening(true);
        });
        client.on('agent_start_talking', () => {
          setSpeaking(true);
          setListening(false);
        });
        client.on('agent_stop_talking', () => {
          setSpeaking(false);
          setListening(true);
        });
        client.on('update', (upd) => {
          if (Array.isArray(upd?.transcript) && upd.transcript.length) {
            const mapped = upd.transcript.map((item) => ({
              speaker: item.role === 'agent' ? 'Clara (Clinic Reception)' : 'Patient',
              text: item.content,
            }));
            setTranscript(mapped);
            transcriptRef.current = mapped;
            const last = mapped[mapped.length - 1];
            if (last?.text) setLiveCaption(last.role === 'user' ? last.text : '');
          }
        });
        client.on('call_ended', () => {
          if (phaseRef.current === 'calling') {
            retellClientRef.current = null;
            finalizeCallOnBackend();
          }
        });
        client.on('error', (e) => {
          setErr(typeof e === 'string' ? e : 'Voice connection interrupted.');
          stopAudioAndMic();
        });

        setPhase('calling');
        phaseRef.current = 'calling';
        await client.startCall({ accessToken: res.access_token });
      } else {
        setCallMode('voice_reception');
        setPhase('calling');
        phaseRef.current = 'calling';
        speakOut(res.greeting);
      }
    } catch (e) {
      stopAudioAndMic();
      setPhase('idle');
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    mutedRef.current = next;
    if (callMode === 'live' && retellClientRef.current) {
      try {
        if (next) retellClientRef.current.mute();
        else retellClientRef.current.unmute();
      } catch {}
      return;
    }
    if (next) {
      if (recogRef.current) { try { recogRef.current.onend = null; recogRef.current.stop(); } catch {} }
      setListening(false);
    } else if (phase === 'calling' && !speaking) {
      startMicListener();
    }
  };

  const endCall = async () => {
    phaseRef.current = 'ending';
    stopAudioAndMic();
    await finalizeCallOnBackend();
  };

  const resetAndClose = () => {
    phaseRef.current = 'idle';
    stopAudioAndMic();
    setPhase('idle');
    setTranscript([]);
    setBookedAppt(null);
    setLiveCaption('');
    setErr('');
    onClose();
  };

  const mmss = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;

  return (
    <Modal
      open={open}
      onClose={resetAndClose}
      title="Clinic Voice Reception"
      subtitle="Speak with Clara, our voice reception assistant, to schedule an appointment directly."
      maxWidth="max-w-md"
    >
      <div className="space-y-4">
        <Notice tone="error">{err}</Notice>

        {phase === 'idle' && (
          <div className="overflow-hidden rounded-[1.75rem] border border-[#0C1B48]/12 bg-white shadow-sm">
            <div className="px-6 py-7 text-center text-[#EEF4FC]" style={{ backgroundColor: C.navy }}>
              <div className="mx-auto grid h-16 w-16 place-items-center rounded-full bg-[#F2EA1E] text-[#0C1B48]">
                <PhoneCall className="h-7 w-7" />
              </div>
              <p className="mt-4 text-2xl font-light" style={{ fontFamily: SERIF }}>Clara &middot; Clinic Reception</p>
              <div className="mt-2 inline-flex items-center gap-2 rounded-full bg-[#EEF4FC]/10 px-3 py-1 text-xs text-[#EEF4FC]/90">
                <span className="h-2 w-2 rounded-full bg-[#F2EA1E]" />
                Voice Reception &middot; Available Now
              </div>
            </div>

            <div className="space-y-5 p-6">
              <div className="flex items-center justify-between gap-3 rounded-2xl bg-[#EEF4FC] px-4 py-3">
                <span className="text-xs font-semibold uppercase tracking-wider text-[#0C1B48]/60">Calling from state</span>
                <select
                  value={stateCode}
                  onChange={(e) => setStateCode(e.target.value)}
                  className="rounded-full border border-[#0C1B48]/15 bg-white px-3 py-1 text-sm font-semibold text-[#0C1B48] outline-none"
                >
                  {meta.us_states.map((s) => (
                    <option key={s.code} value={s.code}>{s.name} ({s.code})</option>
                  ))}
                </select>
              </div>

              <p className="text-center text-xs leading-relaxed text-[#0C1B48]/65">
                Tap below and tell Clara your preferred doctor, date, time, and symptoms. She will book the appointment straight into the doctor&apos;s schedule.
              </p>

              <Btn variant="lemon" size="lg" loading={busy} onClick={startCall} className="w-full">
                <PhoneCall className="h-4 w-4" /> Call Clinic Reception
              </Btn>
            </div>
          </div>
        )}

        {phase === 'calling' && (
          <div className="rounded-[1.75rem] px-6 py-8 text-center text-[#EEF4FC]" style={{ backgroundColor: C.navy }}>
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#62A7EA]">
              {thinking ? 'Checking Doctor Schedule...' : speaking ? 'Clara Speaking' : muted ? 'Microphone Muted' : listening ? 'Listening...' : 'Connected'}
            </p>
            <p className="mt-1 text-2xl font-light" style={{ fontFamily: SERIF }}>Clara &middot; US Telemedicine</p>
            <p className="mt-2 text-base font-semibold tabular-nums text-[#F2EA1E]">{mmss}</p>

            <div className="my-6 flex justify-center">
              <motion.div
                animate={{ scale: speaking || listening ? [1, 1.08, 1] : 1 }}
                transition={{ duration: 1.5, repeat: Infinity, ease: 'easeInOut' }}
                className="grid h-24 w-24 place-items-center rounded-full bg-[#F2EA1E] text-[#0C1B48]"
              >
                <Volume2 className="h-9 w-9" />
              </motion.div>
            </div>

            {bookedAppt && (
              <div className="mb-4 rounded-2xl border border-[#F2EA1E]/60 bg-[#F2EA1E]/15 p-3.5 text-left text-xs text-[#EEF4FC]">
                <p className="font-semibold text-[#F2EA1E]">Appointment Confirmed!</p>
                <p className="mt-1">{bookedAppt.doctor_name} &middot; {bookedAppt.scheduled_label}</p>
                <p className="opacity-80">Reason: {bookedAppt.condition_category}</p>
              </div>
            )}

            <div className="rounded-2xl bg-[#EEF4FC]/10 p-4 text-left text-xs leading-relaxed text-[#EEF4FC]/90">
              <p className="mb-1 text-[0.65rem] font-semibold uppercase tracking-wider text-[#62A7EA]">Live Caption</p>
              <p>{liveCaption ? `You: "${liveCaption}..."` : transcript[transcript.length - 1]?.text || 'Connected.'}</p>
              {!micSupported && callMode !== 'live' ? <p className="mt-2 text-[#F2EA1E]">Open in Chrome or Edge to use live microphone input.</p> : null}
            </div>

            <div className="mt-6 flex items-center justify-center gap-4">
              <button
                type="button"
                onClick={toggleMute}
                className="flex h-14 w-14 flex-col items-center justify-center rounded-full border border-[#EEF4FC]/25 transition-colors"
                style={{ backgroundColor: muted ? '#F2EA1E' : 'rgba(238,244,252,0.1)', color: muted ? C.navy : C.frost }}
                aria-label={muted ? 'Unmute microphone' : 'Mute microphone'}
              >
                {muted ? <MicOff className="h-5 w-5" /> : <Mic className="h-5 w-5" />}
              </button>
              <Btn variant="danger" size="lg" loading={busy} onClick={endCall}>
                <PhoneOff className="h-4 w-4" /> End Call
              </Btn>
            </div>

            <p className="mt-4 text-[0.68rem] text-[#EEF4FC]/50">
              {callMode === 'live' ? 'Live Retell WebRTC Voice' : 'Clara Voice Reception'} &middot; {stateCode}
            </p>
          </div>
        )}

        {phase === 'ended' && (
          <Card className="text-center">
            <span className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-[#62A7EA]/20 text-[#1E4FA8]">
              <CheckCircle2 className="h-7 w-7" />
            </span>
            <p className="mt-4 text-2xl font-light" style={{ fontFamily: SERIF }}>
              {bookedAppt ? 'Appointment scheduled' : 'Call logged for the clinic'}
            </p>
            <p className="mt-2 text-sm text-[#0C1B48]/65">
              {bookedAppt
                ? `${bookedAppt.doctor_name} (${bookedAppt.condition_category}). Added to both your visits and the doctor's Appointments.`
                : `Call duration ${mmss} (${stateCode}). The summary, transcript, and call cost are logged in the workspace.`}
            </p>
            <div className="mt-5 flex flex-col gap-2">
              {bookedAppt && onBooked ? (
                <Btn variant="primary" onClick={() => onBooked(bookedAppt.appointment_id)} className="w-full">
                  View My Booked Appointment
                </Btn>
              ) : null}
              <Btn variant={bookedAppt ? 'ghost' : 'primary'} onClick={resetAndClose} className="w-full">Done</Btn>
            </div>
          </Card>
        )}
      </div>
    </Modal>
  );
}

/* ----------------------------------------------------- BOOKING MODAL */

function BookingModal({ doctor, stateCode, tz, onClose, onBooked }) {
  const { meta, setRedFlagAlert } = useAuth();
  const [visitType, setVisitType] = useState('live_video');
  const [slots, setSlots] = useState([]);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [slotIso, setSlotIso] = useState('');
  const [condition, setCondition] = useState(meta.allowed_conditions[0] || 'Cold & Flu');
  const [complaint, setComplaint] = useState('');
  const [lang, setLang] = useState('English');
  const [payment, setPayment] = useState('stripe_card');
  const [docType, setDocType] = useState('Old Prescription');
  const [docTitle, setDocTitle] = useState('');
  const [docFile, setDocFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const fileRef = useRef(null);

  useEffect(() => {
    if (!doctor) return;
    setErr('');
    setSlotsLoading(true);
    apiFetch(`/doctors/${dId(doctor)}/available-slots?patient_timezone=${encodeURIComponent(tz)}`)
      .then((d) => {
        const list = normSlots(pickList(d, ['slots', 'available_slots']), tz);
        setSlots(list);
        setSlotIso(list[0]?.iso || '');
      })
      .catch(() => setSlots([]))
      .finally(() => setSlotsLoading(false));
  }, [doctor, tz]);

  if (!doctor) return null;

  const videoFee = Number(doctor.live_video_fee_usd ?? meta.default_live_video_fee_usd ?? 69);
  const asyncFee = Number(doctor.async_express_fee_usd ?? meta.default_async_express_fee_usd ?? 29);
  const fee = visitType === 'live_video' ? videoFee : asyncFee;

  const submit = async (e) => {
    e.preventDefault();
    if (!complaint.trim()) { setErr('Please describe your health concern for the doctor.'); return; }
    if (visitType === 'live_video' && !slotIso) { setErr('Please pick an available appointment time slot.'); return; }
    setBusy(true); setErr('');
    try {
      const body = {
        doctor_id: dId(doctor),
        visit_type: visitType,
        patient_physical_state: stateCode,
        patient_timezone: tz,
        condition_category: condition,
        chief_complaint: complaint.trim(),
        preferred_language: lang,
        payment_method: payment,
      };
      if (visitType === 'live_video' && slotIso) body.scheduled_start_utc = slotIso;
      const res = await apiFetch('/appointments', { method: 'POST', body: JSON.stringify(body) });
      const newId = apptId(res);

      // Optional document upload tied directly to this appointment
      if (docFile && newId) {
        const fd = new FormData();
        fd.append('title', docTitle.trim() || docFile.name);
        fd.append('document_type', docType);
        fd.append('appointment_id', String(newId));
        fd.append('file', docFile);
        await apiFetch('/patients/me/labs', { method: 'POST', body: fd }).catch(() => {});
      }

      onBooked(newId);
    } catch (e2) {
      if (e2 instanceof ApiError && e2.detail && e2.detail.red_flag) {
        setRedFlagAlert(e2.detail.red_flag);
      }
      setErr(errText(e2));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={!!doctor}
      onClose={onClose}
      title={`Book with ${nameOf(doctor)}`}
      subtitle={`${doctor.specialty || 'Licensed Physician'} · State: ${stateCode} · ${tz}`}
    >
      <form onSubmit={submit} className="space-y-5">
        <div className="grid gap-3 sm:grid-cols-2">
          <button
            type="button"
            onClick={() => setVisitType('live_video')}
            className="rounded-2xl border p-4 text-left transition-all"
            style={{
              backgroundColor: visitType === 'live_video' ? C.lemon : '#FFFFFF',
              borderColor: visitType === 'live_video' ? C.navy : 'rgba(12,27,72,0.12)',
            }}
          >
            <div className="flex items-center justify-between">
              <Video className="h-5 w-5" />
              <span className="text-2xl font-light" style={{ fontFamily: SERIF }}>${videoFee}</span>
            </div>
            <p className="mt-2 font-semibold">Live HD Video Visit</p>
            <p className="text-xs text-[#0C1B48]/70">Face-to-face doctor consultation at your chosen slot.</p>
          </button>

          <button
            type="button"
            onClick={() => setVisitType('async_express')}
            className="rounded-2xl border p-4 text-left transition-all"
            style={{
              backgroundColor: visitType === 'async_express' ? C.lemon : '#FFFFFF',
              borderColor: visitType === 'async_express' ? C.navy : 'rgba(12,27,72,0.12)',
            }}
          >
            <div className="flex items-center justify-between">
              <MessageSquare className="h-5 w-5" />
              <span className="text-2xl font-light" style={{ fontFamily: SERIF }}>${asyncFee}</span>
            </div>
            <p className="mt-2 font-semibold">Express Async Consult</p>
            <p className="text-xs text-[#0C1B48]/70">No video needed — send your symptoms &amp; documents directly to the doctor.</p>
          </button>
        </div>

        {visitType === 'live_video' && (
          <Card>
            <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-[#0C1B48]/55">Select appointment slot ({tz})</p>
            {slotsLoading ? (
              <Spinner label="Loading available times" />
            ) : slots.length ? (
              <div className="grid max-h-40 grid-cols-2 gap-2 overflow-y-auto sm:grid-cols-3">
                {slots.slice(0, 18).map((s) => {
                  const on = s.iso === slotIso;
                  return (
                    <button
                      key={s.iso}
                      type="button"
                      onClick={() => setSlotIso(s.iso)}
                      className="rounded-xl border px-3 py-2 text-xs font-semibold transition-colors"
                      style={{
                        backgroundColor: on ? C.navy : '#EEF4FC',
                        color: on ? C.frost : C.navy,
                        borderColor: on ? C.navy : 'rgba(12,27,72,0.12)',
                      }}
                    >
                      {s.label}
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="text-sm text-[#0C1B48]/60">No open video slots found. You can switch to Express Async Consult.</p>
            )}
          </Card>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Health condition">
            <Select value={condition} onChange={(e) => setCondition(e.target.value)}>
              {meta.allowed_conditions.map((c) => <option key={c}>{c}</option>)}
            </Select>
          </Field>
          <Field label="Describe your symptoms / health details" className="sm:col-span-2" hint="Sent directly to your licensed doctor. Emergency symptoms automatically trigger 911 / 988 safety guidance.">
            <Textarea
              value={complaint}
              onChange={(e) => setComplaint(e.target.value)}
              placeholder="e.g., Sore throat and mild cough since Monday, no fever..."
              required
            />
          </Field>
          <Field label="Payment method" className="sm:col-span-2">
            <Select value={payment} onChange={(e) => setPayment(e.target.value)}>
              <option value="stripe_card">Credit or debit card (${fee})</option>
              <option value="hsa_fsa">HSA / FSA card (${fee})</option>
              <option value="insurance_copay">Verified health insurance copay</option>
            </Select>
          </Field>
        </div>

        <div className="rounded-2xl border border-[#0C1B48]/12 bg-white p-4">
          <p className="text-xs font-semibold uppercase tracking-wider text-[#0C1B48]/55">Attach medical document (optional — visible to your doctor)</p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <Field label="Document type">
              <Select value={docType} onChange={(e) => setDocType(e.target.value)}>
                {DOC_TYPES.map((dt) => <option key={dt}>{dt}</option>)}
              </Select>
            </Field>
            <Field label="Document title">
              <Input value={docTitle} onChange={(e) => setDocTitle(e.target.value)} placeholder="e.g., Chest X-Ray or Old Rx" />
            </Field>
          </div>
          <input
            ref={fileRef}
            type="file"
            accept=".pdf,image/*"
            className="hidden"
            onChange={(e) => setDocFile(e.target.files?.[0] || null)}
          />
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Btn size="sm" variant="ghost" onClick={() => fileRef.current?.click()}>
              <Upload className="h-4 w-4" /> {docFile ? docFile.name.slice(0, 28) : 'Attach PDF / X-Ray / Photo'}
            </Btn>
            {docFile ? <Btn size="sm" variant="ghost" onClick={() => { setDocFile(null); if (fileRef.current) fileRef.current.value = ''; }}>Remove</Btn> : null}
          </div>
        </div>

        <Notice tone="error">{err}</Notice>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#0C1B48]/10 pt-4">
          <div>
            <p className="text-xs text-[#0C1B48]/55">Estimated visit fee</p>
            <p className="text-2xl font-light" style={{ fontFamily: SERIF }}>${fee}.00</p>
          </div>
          <div className="flex gap-2">
            <Btn variant="ghost" onClick={onClose}>Cancel</Btn>
            <Btn type="submit" variant="primary" size="lg" loading={busy}>Confirm and book visit</Btn>
          </div>
        </div>
      </form>
    </Modal>
  );
}

/* ----------------------------------------------- FIND A DOCTOR TAB */

function BookTab({ onBooked }) {
  const { meta } = useAuth();
  const [stateCode, setStateCode] = useState('TX');
  const [specialty, setSpecialty] = useState('');
  const [lang, setLang] = useState('');
  const [tz, setTz] = useState('America/Chicago');
  const [docs, setDocs] = useState(null);
  const [err, setErr] = useState('');
  const [bookingDoc, setBookingDoc] = useState(null);
  const [retellOpen, setRetellOpen] = useState(false);

  useEffect(() => {
    apiFetch('/patients/me')
      .then((d) => {
        const p = d?.patient || d?.profile || d || {};
        if (p.home_state) setStateCode(p.home_state);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!stateCode) return;
    setDocs(null); setErr('');
    const qs = new URLSearchParams({ state: stateCode });
    if (specialty) qs.set('specialty', specialty);
    if (lang) qs.set('language', lang);
    apiFetch(`/doctors/discover?${qs.toString()}`)
      .then((d) => setDocs(pickList(d, ['doctors'])))
      .catch((e) => { setErr(errText(e)); setDocs([]); });
  }, [stateCode, specialty, lang]);

  const specialties = useMemo(() => {
    const base = new Set(['Family Medicine & Urgent Care', 'Internal Medicine & Dermatology', 'Urgent Care & Allergies']);
    (docs || []).forEach((d) => { if (d.specialty) base.add(d.specialty); });
    return Array.from(base);
  }, [docs]);

  return (
    <div className="space-y-6">
      {/* Filter bar + Retell AI quick call action */}
      <Card>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-[1.35rem] font-light" style={{ fontFamily: SERIF }}>Filter verified doctors</h3>
            <p className="text-sm text-[#0C1B48]/60">Only Admin-approved physicians licensed in your selected state are displayed.</p>
          </div>
          <Btn variant="lemon" size="sm" onClick={() => setRetellOpen(true)}>
            <PhoneCall className="h-4 w-4" /> Call Clinic Reception
          </Btn>
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Your US state (required)">
            <Select value={stateCode} onChange={(e) => setStateCode(e.target.value)}>
              {meta.us_states.map((s) => <option key={s.code} value={s.code}>{s.name} ({s.code})</option>)}
            </Select>
          </Field>
          <Field label="Specialty">
            <Select value={specialty} onChange={(e) => setSpecialty(e.target.value)}>
              <option value="">All specialties</option>
              {specialties.map((s) => <option key={s} value={s}>{s}</option>)}
            </Select>
          </Field>
          <Field label="Display timezone">
            <Select value={tz} onChange={(e) => setTz(e.target.value)}>
              {meta.us_timezones.map((z) => <option key={z} value={z}>{z}</option>)}
            </Select>
          </Field>
        </div>
      </Card>

      <Notice tone="error">{err}</Notice>

      {/* Full-width Doctors Table — zero empty wasted space */}
      <Card>
        <SectionHead
          title={`Available doctors in ${stateCode}`}
          sub={docs ? `${docs.length} licensed doctor${docs.length === 1 ? '' : 's'} matched your filter.` : 'Searching licensed physicians...'}
          right={<Chip tone="glacier">State-verified</Chip>}
        />

        {docs === null ? (
          <Spinner label="Loading licensed doctors" />
        ) : docs.length === 0 ? (
          <Empty
            icon={Stethoscope}
            title={`No doctors currently licensed in ${stateCode}`}
            body="Try selecting Texas (TX), California (CA), New York (NY), Florida (FL), or Illinois (IL), or clear the specialty/language filter."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[780px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-[#0C1B48]/12 text-[0.72rem] font-semibold uppercase tracking-[0.12em] text-[#0C1B48]/55">
                  <th className="py-3 pr-3">S.No</th>
                  <th className="py-3 pr-4">Doctor</th>
                  <th className="py-3 pr-4">Specialty</th>
                  <th className="py-3 pr-4">Licensed States</th>
                  <th className="py-3 pr-4">Languages</th>
                  <th className="py-3 pr-4">Video Visit</th>
                  <th className="py-3 pr-4">Express Chat</th>
                  <th className="py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#0C1B48]/8">
                {docs.map((d, idx) => {
                  const states = d.approved_states || d.licensed_states || [stateCode];
                  const langs = Array.isArray(d.languages_spoken) ? d.languages_spoken : ['English'];
                  const vFee = Number(d.live_video_fee_usd ?? 69);
                  const aFee = Number(d.async_express_fee_usd ?? 29);
                  return (
                    <tr key={dId(d)} className="transition-colors hover:bg-[#EEF4FC]/70">
                      <td className="py-4 pr-3 font-semibold text-[#0C1B48]/55">{idx + 1}</td>
                      <td className="py-4 pr-4">
                        <p className="font-semibold text-[#0C1B48]">{nameOf(d)}</p>
                        {d.npi_number ? <p className="text-xs text-[#0C1B48]/50">NPI: {d.npi_number}</p> : null}
                      </td>
                      <td className="py-4 pr-4 text-[#0C1B48]/80">{d.specialty || 'General Telemedicine'}</td>
                      <td className="py-4 pr-4">
                        <div className="flex flex-wrap gap-1">
                          {states.slice(0, 5).map((st) => (
                            <Chip key={st} tone={st === stateCode ? 'navy' : 'soft'}>{st}</Chip>
                          ))}
                        </div>
                      </td>
                      <td className="py-4 pr-4 text-xs text-[#0C1B48]/75">English</td>
                      <td className="py-4 pr-4 font-semibold">${vFee}</td>
                      <td className="py-4 pr-4 font-semibold">${aFee}</td>
                      <td className="py-4 text-right">
                        <Btn size="sm" variant="primary" onClick={() => setBookingDoc(d)}>
                          Book Visit
                        </Btn>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <BookingModal
        doctor={bookingDoc}
        stateCode={stateCode}
        tz={tz}
        onClose={() => setBookingDoc(null)}
        onBooked={(id) => { setBookingDoc(null); onBooked(id); }}
      />
      <RetellCallModal open={retellOpen} onClose={() => setRetellOpen(false)} defaultState={stateCode} tz={tz} onBooked={(id) => { setRetellOpen(false); onBooked(id); }} />
    </div>
  );
}

/* ------------------------------------------- VISIT DETAILS MODAL */

function WaitingRoomInline({ id }) {
  const { meta } = useAuth();
  const [st, setSt] = useState(null);
  const [stateCode, setStateCode] = useState('TX');
  const [room, setRoom] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const load = useCallback(async () => {
    try { setSt(await apiFetch(`/appointments/${id}/waiting-room/status`)); } catch (e) { setErr(errText(e)); }
  }, [id]);

  useEffect(() => { load(); }, [load]);

  const checkIn = async () => {
    setBusy(true); setErr('');
    try {
      const fd = new FormData();
      fd.append('confirmed_physical_state', stateCode);
      await apiFetch(`/appointments/${id}/waiting-room/check-in`, { method: 'POST', body: fd });
      await load();
      const r = await apiFetch(`/appointments/${id}/video-room`);
      setRoom(r);
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };

  const openRoom = async () => {
    setBusy(true); setErr('');
    try { setRoom(await apiFetch(`/appointments/${id}/video-room`)); } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };

  return (
    <Card>
      <SectionHead title="Live video waiting room" sub="Confirm your current US state to check in and join the HD video call." />
      <Notice tone="error">{err}</Notice>
      {st && (
        <div className="mb-4 flex flex-wrap gap-2">
          <Chip tone="glacier">Status: {humanize(st.status || 'scheduled')}</Chip>
          {st.remaining_grace_minutes != null ? <Chip tone="lemon">Grace window: {st.remaining_grace_minutes} min left</Chip> : null}
          {st.noshow_fee_waived_reason ? <Chip tone="navy">{st.noshow_fee_waived_reason}</Chip> : null}
        </div>
      )}
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Confirm physical US state" className="min-w-[200px]">
          <Select value={stateCode} onChange={(e) => setStateCode(e.target.value)}>
            {meta.us_states.map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}
          </Select>
        </Field>
        <Btn variant="primary" loading={busy} onClick={checkIn}>Check in</Btn>
        <Btn variant="glacier" loading={busy} onClick={openRoom}><Video className="h-4 w-4" /> Get video room link</Btn>
      </div>
      {room && (room.video_room_url || room.join_url) && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-[#0C1B48] p-4 text-[#EEF4FC]">
          <p className="text-sm">Your secure Jitsi HD video room is ready.</p>
          <a
            href={room.video_room_url || room.join_url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 rounded-full bg-[#F2EA1E] px-4 py-2 text-sm font-semibold text-[#0C1B48]"
          >
            <Video className="h-4 w-4" /> Open Video Call
          </a>
        </div>
      )}
    </Card>
  );
}

function DirectChatInline({ id }) {
  const { setRedFlagAlert } = useAuth();
  const [msgs, setMsgs] = useState(null);
  const [text, setText] = useState('');
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const fRef = useRef(null);

  const load = useCallback(async () => {
    try { setMsgs(pickList(await apiFetch(`/appointments/${id}/messages`), ['messages'])); } catch (e) { setErr(errText(e)); setMsgs([]); }
  }, [id]);
  useEffect(() => { load(); }, [load]);

  const send = async (e) => {
    e.preventDefault();
    if (!text.trim() && !file) return;
    setBusy(true); setErr('');
    try {
      const fd = new FormData();
      fd.append('text', text.trim() || 'Attached a file');
      if (file) fd.append('photo', file);
      await apiFetch(`/appointments/${id}/messages`, { method: 'POST', body: fd });
      setText(''); setFile(null); if (fRef.current) fRef.current.value = '';
      load();
    } catch (e2) {
      if (e2 instanceof ApiError && e2.detail && e2.detail.red_flag) setRedFlagAlert(e2.detail.red_flag);
      setErr(errText(e2));
    } finally { setBusy(false); }
  };

  return (
    <Card>
      <SectionHead title="Direct messages with your doctor" sub="Your messages are delivered straight to your doctor." />
      <Notice tone="error">{err}</Notice>
      <div className="mb-4 max-h-60 space-y-2.5 overflow-y-auto pr-1">
        {msgs === null ? <Spinner label="Loading messages" /> : msgs.length === 0 ? (
          <p className="text-sm text-[#0C1B48]/55">No messages yet. Write a message to your doctor below.</p>
        ) : msgs.map((m, i) => {
          const isDoc = m.sender_role === 'doctor';
          return (
            <div key={m.id || i} className={`rounded-2xl p-3.5 text-sm ${isDoc ? 'mr-6 bg-[#62A7EA]/15' : 'ml-6 bg-[#0C1B48] text-[#EEF4FC]'}`}>
              <p className={`text-[0.68rem] font-semibold uppercase tracking-wider ${isDoc ? 'text-[#1E4FA8]' : 'text-[#F2EA1E]'}`}>
                {isDoc ? 'Doctor' : 'You'}
              </p>
              <p className="mt-1 leading-relaxed">{m.original_text}</p>
              {m.attachment_original_name ? <p className="mt-1 text-xs opacity-75">Attachment: {m.attachment_original_name}</p> : null}
            </div>
          );
        })}
      </div>
      <form onSubmit={send} className="space-y-2">
        <div className="flex flex-wrap gap-2">
          <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Type a message for your doctor..." className="flex-1" />
          <input ref={fRef} type="file" accept=".pdf,image/*" className="hidden" onChange={(e) => setFile(e.target.files?.[0] || null)} />
          <Btn size="sm" variant="ghost" onClick={() => fRef.current?.click()}><Upload className="h-4 w-4" /> {file ? file.name.slice(0, 14) : 'Attach'}</Btn>
          <Btn type="submit" size="sm" variant="primary" loading={busy}><Send className="h-4 w-4" /> Send</Btn>
        </div>
      </form>
    </Card>
  );
}

function VisitDetailsModal({ appointmentId, onClose, onDataChanged }) {
  const [details, setDetails] = useState(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [innerTab, setInnerTab] = useState('overview');
  const [docType, setDocType] = useState('Old Prescription');
  const [docTitle, setDocTitle] = useState('');
  const [docFile, setDocFile] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [uploadMsg, setUploadMsg] = useState('');
  const [fhirBusy, setFhirBusy] = useState(false);
  const fileRef = useRef(null);

  const loadDetails = useCallback(async () => {
    if (!appointmentId) return;
    setLoading(true); setErr('');
    try {
      setDetails(await apiFetch(`/appointments/${appointmentId}/details`));
    } catch (e) {
      setErr(errText(e));
    } finally {
      setLoading(false);
    }
  }, [appointmentId]);

  useEffect(() => {
    if (appointmentId) {
      setInnerTab('overview');
      setUploadMsg('');
      loadDetails();
    }
  }, [appointmentId, loadDetails]);

  const uploadDoc = async (e) => {
    e.preventDefault();
    if (!docFile) { setErr('Choose a PDF or image file to upload.'); return; }
    setUploading(true); setErr(''); setUploadMsg('');
    try {
      const fd = new FormData();
      fd.append('title', docTitle.trim() || docFile.name);
      fd.append('document_type', docType);
      fd.append('appointment_id', String(appointmentId));
      fd.append('file', docFile);
      await apiFetch('/patients/me/labs', { method: 'POST', body: fd });
      setDocTitle(''); setDocFile(null); if (fileRef.current) fileRef.current.value = '';
      setUploadMsg('Document uploaded and shared with your doctor.');
      await loadDetails();
      if (onDataChanged) onDataChanged();
    } catch (e2) {
      setErr(errText(e2));
    } finally {
      setUploading(false);
    }
  };

  const downloadErx = async (rxId) => {
    try {
      const blob = await apiFetch(`/appointments/${appointmentId}/prescriptions/${rxId}/pdf`, { responseType: 'blob' });
      saveBlob(blob, `eRx-${rxId}.pdf`);
    } catch (e) { setErr(errText(e)); }
  };

  const downloadFhir = async () => {
    setFhirBusy(true);
    try {
      const d = await apiFetch(`/appointments/${appointmentId}/fhir-export`);
      saveBlob(new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' }), `visit-${appointmentId}-fhir.json`);
    } catch (e) { setErr(errText(e)); } finally { setFhirBusy(false); }
  };

  const a = details?.appointment;
  const docs = details?.documents || [];
  const rxs = details?.prescriptions || [];
  const notes = details?.clinical_notes || [];

  return (
    <Modal
      open={!!appointmentId}
      onClose={onClose}
      title={a ? `${a.condition_category} — ${a.doctor_name}` : 'Visit health details'}
      subtitle={a ? `${fmtWhen(apptWhen(a), a.patient_timezone)} · ${a.doctor_specialty} · State: ${a.patient_physical_state}` : undefined}
      maxWidth="max-w-4xl"
    >
      {loading && !details ? (
        <Spinner label="Loading visit record" />
      ) : (
        <div className="space-y-5">
          <Notice tone="error">{err}</Notice>
          {a && (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap gap-2">
                <Chip tone={statusTone(a.status)}>{humanize(a.status)}</Chip>
                <Chip tone="navy">{isAsyncVisit(a) ? 'Express Async' : 'Live HD Video'}</Chip>
                <Chip tone="soft">{docs.length} Document{docs.length === 1 ? '' : 's'}</Chip>
                <Chip tone="glacier">{rxs.length} Tablet{rxs.length === 1 ? '' : 's'}</Chip>
              </div>
              <Seg
                id="visit-detail-tab"
                value={innerTab}
                onChange={setInnerTab}
                options={[
                  { value: 'overview', label: 'Health Details' },
                  { value: 'documents', label: `Reports (${docs.length})` },
                  { value: 'tablets', label: `Tablets (${rxs.length})` },
                  { value: 'actions', label: isPastVisit(a) ? 'Chat and Export' : 'Video and Chat' },
                ]}
              />
            </div>
          )}

          {innerTab === 'overview' && a && (
            <div className="space-y-4">
              <Card>
                <SectionHead title="Health condition and reported symptoms" />
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wider text-[#0C1B48]/50">Condition category</p>
                    <p className="mt-1 font-semibold">{a.condition_category}</p>
                  </div>
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wider text-[#0C1B48]/50">Attending physician</p>
                    <p className="mt-1 font-semibold">{a.doctor_name} {a.doctor_npi ? `(NPI: ${a.doctor_npi})` : ''}</p>
                  </div>
                  <div className="sm:col-span-2">
                    <p className="text-xs font-semibold uppercase tracking-wider text-[#0C1B48]/50">Reported symptoms / patient note</p>
                    <p className="mt-1 rounded-2xl bg-[#EEF4FC] p-4 text-sm leading-relaxed">{a.chief_complaint || 'No notes recorded.'}</p>
                  </div>
                </div>
              </Card>

              <Card>
                <SectionHead title="Doctor clinical summary and care plan" sub="Signed medical record from your physician for this visit date." />
                {notes.length === 0 ? (
                  <p className="text-sm text-[#0C1B48]/60">No signed doctor clinical summary yet for this visit. It will appear here once your doctor completes the consultation.</p>
                ) : (
                  <div className="space-y-4">
                    {notes.map((n) => (
                      <div key={n.id} className="space-y-3 rounded-2xl border border-[#0C1B48]/10 bg-[#EEF4FC]/70 p-4 text-sm">
                        {n.assessment ? <div><p className="text-xs font-semibold uppercase tracking-wider text-[#1E4FA8]">Assessment / Diagnosis</p><p className="mt-1">{n.assessment}</p></div> : null}
                        {n.plan ? <div><p className="text-xs font-semibold uppercase tracking-wider text-[#1E4FA8]">Treatment Plan</p><p className="mt-1">{n.plan}</p></div> : null}
                        {n.patient_instructions_en ? <div><p className="text-xs font-semibold uppercase tracking-wider text-[#1E4FA8]">Care Instructions</p><p className="mt-1 font-medium">{n.patient_instructions_en}</p></div> : null}
                        {Array.isArray(n.icd10_codes) && n.icd10_codes.length > 0 && (
                          <div className="flex flex-wrap gap-1.5 pt-1">
                            {n.icd10_codes.map((c, idx) => <Chip key={idx} tone="navy">{c.code}: {c.description}</Chip>)}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </Card>
            </div>
          )}

          {innerTab === 'documents' && (
            <div className="space-y-4">
              <Card>
                <SectionHead
                  title="Attached reports and documents for this visit"
                  sub="Old prescriptions, X-rays, scan reports, and lab reports linked to this date. Your doctor can view and download these immediately."
                />
                {docs.length === 0 ? (
                  <Empty icon={FolderOpen} title="No documents attached to this visit yet" body="Upload an old prescription, X-ray, scan report, or lab PDF below so your doctor can review it." />
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[540px] border-collapse text-left text-sm">
                      <thead>
                        <tr className="border-b border-[#0C1B48]/12 text-[0.72rem] font-semibold uppercase tracking-wider text-[#0C1B48]/55">
                          <th className="py-2.5 pr-3">Type</th>
                          <th className="py-2.5 pr-4">Document Title</th>
                          <th className="py-2.5 pr-4">File</th>
                          <th className="py-2.5 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#0C1B48]/8">
                        {docs.map((d) => (
                          <tr key={d.id}>
                            <td className="py-3 pr-3"><Chip tone="glacier">{d.document_type || 'Report'}</Chip></td>
                            <td className="py-3 pr-4 font-semibold">{d.title}</td>
                            <td className="py-3 pr-4 text-xs text-[#0C1B48]/65">{d.original_filename}</td>
                            <td className="py-3 text-right">
                              <div className="inline-flex gap-2">
                                <Btn
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => openFileInNewTab(`/appointments/${appointmentId}/documents/${d.id}/file`, d.original_filename).catch((e) => setErr(errText(e)))}
                                >
                                  <Eye className="h-3.5 w-3.5" /> View
                                </Btn>
                                <Btn
                                  size="sm"
                                  variant="primary"
                                  onClick={() => apiFetch(`/appointments/${appointmentId}/documents/${d.id}/file`, { responseType: 'blob' }).then((b) => saveBlob(b, d.original_filename)).catch((e) => setErr(errText(e)))}
                                >
                                  <Download className="h-3.5 w-3.5" /> Download
                                </Btn>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>

              <Card>
                <SectionHead title="Upload a report for this visit" sub="Supports PDF, JPG, PNG, and WEBP (up to 10 MB). Stored securely and visible on the Doctor dashboard." />
                <form onSubmit={uploadDoc} className="space-y-3">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="Document type">
                      <Select value={docType} onChange={(e) => setDocType(e.target.value)}>
                        {DOC_TYPES.map((dt) => <option key={dt}>{dt}</option>)}
                      </Select>
                    </Field>
                    <Field label="Document title">
                      <Input value={docTitle} onChange={(e) => setDocTitle(e.target.value)} placeholder="e.g., Prior Blood Test or Chest X-Ray" />
                    </Field>
                  </div>
                  <input ref={fileRef} type="file" accept=".pdf,image/*" className="hidden" onChange={(e) => setDocFile(e.target.files?.[0] || null)} />
                  <div className="flex flex-wrap items-center gap-2">
                    <Btn size="sm" variant="ghost" onClick={() => fileRef.current?.click()}>
                      <Upload className="h-4 w-4" /> {docFile ? docFile.name.slice(0, 28) : 'Choose PDF or Image'}
                    </Btn>
                    <Btn type="submit" size="sm" variant="primary" loading={uploading} disabled={!docFile}>
                      Upload Document
                    </Btn>
                  </div>
                  <Notice tone="ok">{uploadMsg}</Notice>
                </form>
              </Card>
            </div>
          )}

          {innerTab === 'tablets' && (
            <Card>
              <SectionHead title="Prescribed tablets and medications" sub="Doctor-signed prescriptions issued for this appointment." />
              {rxs.length === 0 ? (
                <Empty icon={Pill} title="No signed prescriptions for this visit" body="Once your licensed doctor approves and signs a prescription, your tablets and eRx PDF will appear here." />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[600px] border-collapse text-left text-sm">
                    <thead>
                      <tr className="border-b border-[#0C1B48]/12 text-[0.72rem] font-semibold uppercase tracking-wider text-[#0C1B48]/55">
                        <th className="py-2.5 pr-3">Medication / Tablet</th>
                        <th className="py-2.5 pr-4">Dosage &amp; Schedule</th>
                        <th className="py-2.5 pr-4">Qty / Days</th>
                        <th className="py-2.5 pr-4">Instructions</th>
                        <th className="py-2.5 text-right">eRx PDF</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#0C1B48]/8">
                      {rxs.map((rx) => (
                        <tr key={rx.id}>
                          <td className="py-3 pr-3">
                            <p className="font-semibold text-[#0C1B48]">{rx.medication_name}</p>
                            {rx.generic_name ? <p className="text-xs text-[#0C1B48]/55">Generic: {rx.generic_name}</p> : null}
                            {rx.pharmacy_name ? <p className="text-xs text-[#1E4FA8]">{rx.pharmacy_name}</p> : null}
                          </td>
                          <td className="py-3 pr-4">
                            <p className="font-medium">{rx.dosage}</p>
                            <p className="text-xs text-[#0C1B48]/65">{rx.frequency}</p>
                          </td>
                          <td className="py-3 pr-4 text-xs">{rx.quantity} units / {rx.duration_days} days (Refills: {rx.refills})</td>
                          <td className="py-3 pr-4 text-xs text-[#0C1B48]/80">{rx.instructions_en}</td>
                          <td className="py-3 text-right">
                            {rx.has_pdf ? (
                              <Btn size="sm" variant="primary" onClick={() => downloadErx(rx.id)}>
                                <Download className="h-3.5 w-3.5" /> PDF
                              </Btn>
                            ) : <Chip>Signed</Chip>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          )}

          {innerTab === 'actions' && a && (
            <div className="space-y-4">
              {!isAsyncVisit(a) && !isPastVisit(a) && <WaitingRoomInline id={appointmentId} />}
              <DirectChatInline id={appointmentId} />
              <Card>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="font-semibold">Export HL7 FHIR R4 Visit Summary</p>
                    <p className="text-xs text-[#0C1B48]/60">Download a portable clinical record JSON bundle for external clinics.</p>
                  </div>
                  <Btn size="sm" variant="ghost" loading={fhirBusy} onClick={downloadFhir}>
                    <FileJson className="h-4 w-4" /> Download FHIR JSON
                  </Btn>
                </div>
              </Card>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

/* --------------------------------------- MY VISITS & RECORDS TAB */

function VisitsTab({ focus }) {
  const [appts, setAppts] = useState(null);
  const [filter, setFilter] = useState('all'); // all | present | past
  const [selectedId, setSelectedId] = useState(focus || null);
  const [err, setErr] = useState('');

  const load = useCallback(() => {
    apiFetch('/appointments')
      .then((d) => setAppts(pickList(d, ['appointments'])))
      .catch((e) => { setErr(errText(e)); setAppts([]); });
  }, []);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (focus) setSelectedId(focus); }, [focus]);

  const presentCount = useMemo(() => (appts || []).filter((a) => !isPastVisit(a)).length, [appts]);
  const pastCount = useMemo(() => (appts || []).filter((a) => isPastVisit(a)).length, [appts]);

  const visible = useMemo(() => {
    const list = appts || [];
    if (filter === 'present') return list.filter((a) => !isPastVisit(a));
    if (filter === 'past') return list.filter((a) => isPastVisit(a));
    return list;
  }, [appts, filter]);

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-3">
        <Card>
          <p className="text-xs font-semibold uppercase tracking-wider text-[#0C1B48]/55">Total visits</p>
          <p className="mt-2 text-4xl font-light" style={{ fontFamily: SERIF }}>{appts ? appts.length : '—'}</p>
        </Card>
        <Card>
          <p className="text-xs font-semibold uppercase tracking-wider text-[#0C1B48]/55">Present / Upcoming</p>
          <p className="mt-2 text-4xl font-light text-[#1E4FA8]" style={{ fontFamily: SERIF }}>{appts ? presentCount : '—'}</p>
        </Card>
        <Card>
          <p className="text-xs font-semibold uppercase tracking-wider text-[#0C1B48]/55">Past completed visits</p>
          <p className="mt-2 text-4xl font-light" style={{ fontFamily: SERIF }}>{appts ? pastCount : '—'}</p>
        </Card>
      </div>

      <Notice tone="error">{err}</Notice>

      <Card>
        <SectionHead
          title="Appointment history and health records"
          sub="Click View Details on any appointment date to inspect your health condition, attached reports, and prescribed tablets."
          right={
            <Seg
              id="visit-history-filter"
              value={filter}
              onChange={setFilter}
              options={[
                { value: 'all', label: `All (${appts ? appts.length : 0})` },
                { value: 'present', label: `Present (${presentCount})` },
                { value: 'past', label: `Past (${pastCount})` },
              ]}
            />
          }
        />

        {appts === null ? (
          <Spinner label="Loading your appointment records" />
        ) : visible.length === 0 ? (
          <Empty
            icon={CalendarClock}
            title="No appointments in this view"
            body="Book a doctor from the Find a Doctor tab and your appointments, reports, and prescriptions will appear in this table."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-[#0C1B48]/12 text-[0.72rem] font-semibold uppercase tracking-[0.12em] text-[#0C1B48]/55">
                  <th className="py-3 pr-3">S.No</th>
                  <th className="py-3 pr-4">Appointment Date</th>
                  <th className="py-3 pr-4">Doctor Seen</th>
                  <th className="py-3 pr-4">Condition</th>
                  <th className="py-3 pr-4">Visit Type</th>
                  <th className="py-3 pr-4">Status</th>
                  <th className="py-3 pr-4">Reports / Rx</th>
                  <th className="py-3 text-right">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#0C1B48]/8">
                {visible.map((a, idx) => {
                  const id = apptId(a);
                  const past = isPastVisit(a);
                  return (
                    <tr key={id} className="transition-colors hover:bg-[#EEF4FC]/75">
                      <td className="py-4 pr-3 font-semibold text-[#0C1B48]/55">{idx + 1}</td>
                      <td className="py-4 pr-4">
                        <p className="font-semibold text-[#0C1B48]">{fmtWhen(apptWhen(a), a.patient_timezone)}</p>
                        <p className="text-xs text-[#0C1B48]/50">{past ? 'Past record' : 'Present / Active'}</p>
                      </td>
                      <td className="py-4 pr-4">
                        <p className="font-semibold">{a.doctor_name}</p>
                        <p className="text-xs text-[#0C1B48]/55">{a.doctor_specialty}</p>
                      </td>
                      <td className="py-4 pr-4 text-[#0C1B48]/85">{a.condition_category}</td>
                      <td className="py-4 pr-4">
                        <Chip tone="soft">{isAsyncVisit(a) ? 'Express' : 'Live Video'}</Chip>
                      </td>
                      <td className="py-4 pr-4">
                        <Chip tone={statusTone(a.status)}>{humanize(a.status)}</Chip>
                      </td>
                      <td className="py-4 pr-4 text-xs text-[#0C1B48]/70">
                        {a.documents_count ?? 0} report{(a.documents_count ?? 0) === 1 ? '' : 's'} &middot; {a.prescriptions_count ?? 0} tablet{(a.prescriptions_count ?? 0) === 1 ? '' : 's'}
                      </td>
                      <td className="py-4 text-right">
                        <Btn size="sm" variant="primary" onClick={() => setSelectedId(id)}>
                          <Eye className="h-3.5 w-3.5" /> View Details
                        </Btn>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <VisitDetailsModal
        appointmentId={selectedId}
        onClose={() => setSelectedId(null)}
        onDataChanged={load}
      />
    </div>
  );
}

/* ----------------------------------------------------- PROFILE TAB (PRESERVED) */

const EDITABLE_PATIENT_KEYS = [
  'date_of_birth', 'height_inches', 'weight_lbs', 'home_state', 'preferred_language',
  'insurance_plan_type', 'preferred_pharmacy_name', 'preferred_pharmacy_address',
  'preferred_pharmacy_ncpdp_id', 'allergies', 'current_medications',
];

function buildFields(p) {
  return EDITABLE_PATIENT_KEYS.map((k) => ({ path: [k], value: p[k] ?? '' }));
}

function UploadCard({ title, hint, endpoint, names, Ico, status, onDone }) {
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const ref = useRef(null);
  const go = async () => {
    setBusy(true); setErr(''); setMsg('');
    try {
      const fd = new FormData();
      fd.append((names && names[0]) || 'file', file);
      await apiFetch(endpoint, { method: 'POST', body: fd });
      setMsg('Uploaded. Our team will review it shortly.'); setFile(null); if (ref.current) ref.current.value = '';
      if (onDone) onDone();
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  return (
    <Card hover>
      <div className="flex items-start gap-4">
        <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-[#62A7EA]/20 text-[#1E4FA8]"><Ico className="h-5 w-5" /></span>
        <div className="min-w-0 flex-1"><p className="text-[1.15rem]" style={{ fontFamily: SERIF }}>{title}</p><p className="text-sm text-[#0C1B48]/60">{hint}</p>{status ? <div className="mt-2"><Chip tone={/approv|verif|true/i.test(String(status)) ? 'glacier' : /reject|false/i.test(String(status)) ? 'coral' : 'lemon'}>{humanize(String(status))}</Chip></div> : null}</div>
      </div>
      <input ref={ref} type="file" accept="image/*,.pdf" className="hidden" onChange={(e) => setFile(e.target.files && e.target.files[0] ? e.target.files[0] : null)} />
      <div className="mt-4 flex flex-wrap items-center gap-2"><Btn size="sm" variant="ghost" onClick={() => ref.current && ref.current.click()}><Upload className="h-4 w-4" /> {file ? file.name.slice(0, 22) : 'Choose file'}</Btn><Btn size="sm" variant="primary" loading={busy} disabled={!file} onClick={go}>Upload</Btn></div>
      <div className="mt-3 space-y-2"><Notice tone="ok">{msg}</Notice><Notice tone="error">{err}</Notice></div>
    </Card>
  );
}

function InsuranceUploadCard({ raw, status, onDone }) {
  const [planType, setPlanType] = useState(raw.insurance_plan_type || 'commercial');
  const [provider, setProvider] = useState(raw.insurance_provider || '');
  const [memberId, setMemberId] = useState(raw.insurance_member_id || raw.member_id || '');
  const [groupNum, setGroupNum] = useState(raw.insurance_group_number || raw.group_number || '');
  const [copay, setCopay] = useState(raw.copay_usd ?? 25);
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const ref = useRef(null);

  const go = async (e) => {
    e.preventDefault();
    if (!provider.trim() || !memberId.trim()) { setErr('Enter your insurance provider and member ID.'); return; }
    if (!file) { setErr('Choose an image or PDF of your insurance card.'); return; }
    setBusy(true); setErr(''); setMsg('');
    try {
      const fd = new FormData();
      fd.append('insurance_plan_type', planType);
      fd.append('insurance_provider', provider.trim());
      fd.append('member_id', memberId.trim());
      fd.append('group_number', groupNum.trim());
      fd.append('copay_usd', String(Number(copay) || 0));
      fd.append('file', file);
      await apiFetch('/patients/me/insurance-card', { method: 'POST', body: fd });
      setMsg('Insurance card uploaded for admin verification.');
      setFile(null);
      if (ref.current) ref.current.value = '';
      if (onDone) onDone();
    } catch (e2) { setErr(errText(e2)); } finally { setBusy(false); }
  };

  return (
    <Card hover>
      <div className="flex items-start gap-4">
        <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-[#62A7EA]/20 text-[#1E4FA8]"><CreditCard className="h-5 w-5" /></span>
        <div className="min-w-0 flex-1">
          <p className="text-[1.15rem]" style={{ fontFamily: SERIF }}>US health insurance card</p>
          <p className="text-sm text-[#0C1B48]/60">Front and back in one image or PDF.</p>
          {status ? <div className="mt-2"><Chip tone={/approv|verif|true/i.test(String(status)) ? 'glacier' : /reject|false/i.test(String(status)) ? 'coral' : 'lemon'}>{humanize(String(status))}</Chip></div> : null}
        </div>
      </div>
      <form onSubmit={go} className="mt-4 space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Plan type">
            <Select value={planType} onChange={(e) => setPlanType(e.target.value)}>
              <option value="commercial">Commercial</option>
              <option value="medicaid">Medicaid</option>
              <option value="medicare">Medicare</option>
              <option value="self_pay">Self Pay</option>
            </Select>
          </Field>
          <Field label="Copay (USD)"><Input type="number" min="0" step="1" value={copay} onChange={(e) => setCopay(e.target.value)} /></Field>
          <Field label="Insurance provider"><Input value={provider} onChange={(e) => setProvider(e.target.value)} required placeholder="BlueCross BlueShield" /></Field>
          <Field label="Member ID"><Input value={memberId} onChange={(e) => setMemberId(e.target.value)} required placeholder="BCBS-TX-99102" /></Field>
          <Field label="Group number (optional)" className="sm:col-span-2"><Input value={groupNum} onChange={(e) => setGroupNum(e.target.value)} placeholder="GRP-4401" /></Field>
        </div>
        <input ref={ref} type="file" accept="image/*,.pdf" className="hidden" onChange={(e) => setFile(e.target.files && e.target.files[0] ? e.target.files[0] : null)} />
        <div className="flex flex-wrap items-center gap-2">
          <Btn type="button" size="sm" variant="ghost" onClick={() => ref.current && ref.current.click()}><Upload className="h-4 w-4" /> {file ? file.name.slice(0, 22) : 'Choose file'}</Btn>
          <Btn type="submit" size="sm" variant="primary" loading={busy} disabled={!file}>Upload insurance card</Btn>
        </div>
        <div className="space-y-2"><Notice tone="ok">{msg}</Notice><Notice tone="error">{err}</Notice></div>
      </form>
    </Card>
  );
}

function ProfileTab() {
  const { meta, user } = useAuth();
  const [raw, setRaw] = useState(null);
  const [fields, setFields] = useState([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const loadProfile = useCallback(() => {
    apiFetch('/patients/me').then((d) => { const p = (d && (d.patient || d.profile)) || d || {}; setRaw(p); setFields(buildFields(p)); }).catch((e) => { setErr(errText(e)); setRaw({}); setFields(buildFields({})); });
  }, []);
  useEffect(() => { loadProfile(); }, [loadProfile]);

  const upd = (i, v) => setFields((fs) => fs.map((f, k) => (k === i ? { ...f, value: v } : f)));
  const save = async (e) => {
    e.preventDefault(); setBusy(true); setErr(''); setMsg('');
    try {
      const body = {};
      fields.forEach((f) => {
        const k = f.path[0];
        const v = f.value;
        if (k === 'height_inches' || k === 'weight_lbs') {
          body[k] = v === '' || v == null ? null : Number(v);
        } else if (k === 'date_of_birth') {
          body[k] = v ? String(v).slice(0, 10) : null;
        } else {
          body[k] = v === '' ? null : v;
        }
      });
      await apiFetch('/patients/me', { method: 'PUT', body: JSON.stringify(body) });
      setMsg('Profile saved.');
      loadProfile();
    } catch (e2) { setErr(errText(e2)); } finally { setBusy(false); }
  };

  if (raw == null) return <Spinner label="Loading your profile" />;
  const statuses = Object.entries(raw).filter(([k, v]) => /status|verified/i.test(k) && (typeof v === 'string' || typeof v === 'boolean'));
  const statusOf = (re) => { const hit = statuses.find(([k]) => re.test(k)); return hit ? hit[1] : null; };

  const control = (f, i) => {
    const key = f.path.join('.');
    const last = f.path[f.path.length - 1];
    const label = humanize(f.path.join(' '));
    if (/(^|_)state(_code)?$/i.test(last)) return <Field key={key} label={label}><Select value={f.value} onChange={(e) => upd(i, e.target.value)}><option value="">Select state</option>{meta.us_states.map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}</Select></Field>;
    if (/language/i.test(last)) return <Field key={key} label={label}><Select value={f.value} onChange={(e) => upd(i, e.target.value)}><option value="">Select language</option>{meta.supported_languages.map((l) => <option key={l}>{l}</option>)}</Select></Field>;
    if (last === 'insurance_plan_type') return <Field key={key} label={label}><Select value={f.value} onChange={(e) => upd(i, e.target.value)}><option value="commercial">Commercial</option><option value="medicaid">Medicaid</option><option value="medicare">Medicare</option><option value="self_pay">Self Pay</option></Select></Field>;
    if (last === 'height_inches' || last === 'weight_lbs') return <Field key={key} label={label}><Input type="number" step="0.1" value={f.value} onChange={(e) => upd(i, e.target.value)} /></Field>;
    if (last === 'date_of_birth') return <Field key={key} label={label}><Input type="date" value={f.value ? String(f.value).slice(0, 10) : ''} onChange={(e) => upd(i, e.target.value)} /></Field>;
    if (/allerg|medication/i.test(last)) return <Field key={key} label={label} className="sm:col-span-2"><Textarea value={f.value} onChange={(e) => upd(i, e.target.value)} className="min-h-[5rem]" /></Field>;
    return <Field key={key} label={label}><Input type="text" value={f.value} onChange={(e) => upd(i, e.target.value)} /></Field>;
  };

  return (
    <div className="space-y-6">
      <Card>
        <SectionHead title="Your details" sub={raw.email || (user && user.email) ? `Signed in as ${raw.email || user.email}` : undefined} right={<div className="flex flex-wrap gap-2">{statuses.map(([k, v]) => <Chip key={k} tone={/approv|verif|true/i.test(String(v)) ? 'glacier' : 'lemon'}>{humanize(k)}: {String(v)}</Chip>)}</div>} />
        <form onSubmit={save} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">{fields.map(control)}</div>
          <Notice tone="ok">{msg}</Notice>
          <Notice tone="error">{err}</Notice>
          <Btn type="submit" variant="primary" size="lg" loading={busy}>Save profile and pharmacy</Btn>
        </form>
      </Card>
      <div className="grid gap-6 md:grid-cols-2">
        <InsuranceUploadCard raw={raw} status={statusOf(/insurance/i)} onDone={loadProfile} />
        <UploadCard title="Photo ID" hint="A government-issued photo ID." endpoint="/patients/me/photo-id" names={['file']} Ico={ShieldCheck} status={statusOf(/photo|id_/i)} onDone={loadProfile} />
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- PAGE */

export default function PatientPortal() {
  const [tab, setTab] = useState('book');
  const [focus, setFocus] = useState(null);
  const t = TABS.find((x) => x.id === tab) || TABS[0];
  useEffect(() => { document.title = 'Patient portal | US Telemedicine'; }, []);
  return (
    <PortalShell role="patient" tabs={TABS} active={tab} onChange={setTab} title={t.heading} subtitle={t.subtitle}>
      {tab === 'book' && <BookTab onBooked={(id) => { setFocus(id || null); setTab('visits'); }} />}
      {tab === 'visits' && <VisitsTab focus={focus} />}
      {tab === 'profile' && <ProfileTab />}
    </PortalShell>
  );
}
