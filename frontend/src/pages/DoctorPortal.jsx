import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { AlertTriangle, BadgeCheck, CalendarClock, Check, CheckCircle2, ClipboardList, Clock, Download, Eye, FileSignature, FileText, Headphones, Languages, Lock, MessageSquare, PhoneCall, Pill, Plus, Send, ShieldCheck, Sparkles, Trash2, Upload, User, Video, LifeBuoy, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import { errText, fmtWhen, humanize, nameOf, pickList, saveBlob, sendFlexible } from '../lib/flex';
import PortalShell from '../components/PortalShell';
import LiveNumber from '../components/fx/LiveNumber';
import { Btn, C, Card, Chip, Empty, Field, Input, Notice, Pretty, Reveal, SectionHead, Seg, SERIF, Select, Spinner, Textarea } from '../components/ui/kit';
import { EASE } from '../lib/fx';

const TABS = [
  { id: 'queue', label: 'Daily queue and async inbox', short: 'Queue', icon: CalendarClock, heading: 'Your queue', subtitle: 'Live visits and express consults waiting for you. Open any one in Appointments.' },
  { id: 'consult', label: 'Appointments', short: 'Appointments', icon: Video, heading: 'Appointments', subtitle: 'Patient chart and uploaded documents on the left. Chat, AI scribe, and prescriptions on the right.' },
  { id: 'licenses', label: 'State licenses and fees', short: 'Licenses', icon: BadgeCheck, heading: 'Licenses and fees', subtitle: 'Add a license for every state you treat in, with its certificate. Patients can book you in a state once it is approved.' },
  { id: 'retell', label: 'Voice reception calls', short: 'Calls', icon: PhoneCall, heading: 'Voice reception calls', subtitle: 'Patient calls handled by Clara (clinic voice reception), including auto-booked appointments and full transcripts.' },
  { id: 'tickets', label: 'Raise a ticket', short: 'Support', icon: LifeBuoy, heading: 'Support tickets', subtitle: 'Report any bug, booking issue, or technical question directly to the System Administrator.' },
];

/* ------------------------------------------------------------ helpers */

const apptId = (a) => a.appointment_id ?? a.id;
const apptWhen = (a) => a.scheduled_start ?? a.scheduled_at ?? a.start_time ?? a.starts_at ?? a.slot_start;
const apptType = (a) => String(a.visit_type ?? a.appointment_type ?? a.consult_type ?? a.type ?? '');
const isAsync = (a) => /async/i.test(apptType(a));
const isDone = (a) => /complet|cancel|no_show/i.test(String(a.status || ''));
const patientName = (a) => a.patient_name ?? (a.patient && (a.patient.full_name ?? a.patient.name)) ?? 'Patient';
const statusTone = (s) => { const t = String(s || '').toLowerCase(); return t.includes('no_show') || t.includes('cancel') ? 'coral' : t.includes('complet') || t.includes('sign') ? 'glacier' : 'lemon'; };

const grab = (o, re) => {
  if (!o || typeof o !== 'object') return undefined;
  for (const [k, v] of Object.entries(o)) if (re.test(k) && v != null && v !== '') return v;
  for (const v of Object.values(o)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      for (const [k2, v2] of Object.entries(v)) if (re.test(k2) && v2 != null && v2 !== '') return v2;
    }
  }
  return undefined;
};
const toText = (v) => {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return v.map(toText).join('\n');
  if (typeof v === 'object') return Object.values(v).map(toText).join('\n');
  return String(v);
};
const kycOf = (p) => {
  if (!p) return null;
  const v = p.kyc_status ?? p.verification_status ?? p.approval_status ?? p.status;
  return v == null ? null : String(v);
};
const isApproved = (s) => /approv|verif|active/i.test(s) && !/pending|reject|unverif/i.test(s);
const licStatus = (l) => String(l.status ?? l.review_status ?? l.verification_status ?? 'pending');

/* ---------------------------------------------------------------- QUEUE */

function ApptRow({ a, i, onOpen }) {
  const asyncV = isAsync(a);
  const when = apptWhen(a);
  return (
    <motion.div initial={{ opacity: 0, y: 22 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(i, 8) * 0.05, duration: 0.6, ease: EASE }} whileHover={{ y: -3 }} className="flex flex-wrap items-center gap-4 rounded-[1.5rem] border border-[#0C1B48]/10 bg-white p-4 shadow-[0_14px_40px_-30px_rgba(12,27,72,0.4)] sm:p-5">
      <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-[#62A7EA]/20 text-[#1E4FA8]">{asyncV ? <Languages className="h-5 w-5" /> : <Video className="h-5 w-5" />}</span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[1.1rem]" style={{ fontFamily: SERIF }}>{patientName(a)}</p>
        <p className="truncate text-sm text-[#0C1B48]/60">{when ? fmtWhen(when) : asyncV ? 'Async express consult' : 'Scheduled visit'}{a.chief_complaint ? ` - ${a.chief_complaint}` : ''}</p>
      </div>
      <Chip tone={statusTone(a.status)}>{humanize(a.status || 'scheduled')}</Chip>
      <Btn size="sm" variant="primary" onClick={() => onOpen(apptId(a))}><ClipboardList className="h-4 w-4" /> Open room</Btn>
    </motion.div>
  );
}

function QueueTab({ appts, err, profile, onOpen }) {
  if (appts == null) return <Spinner label="Loading your queue" />;
  const open = appts.filter((a) => !isDone(a));
  const inbox = open.filter(isAsync);
  const live = open.filter((a) => !isAsync(a));
  const done = appts.filter((a) => /complet/i.test(String(a.status || ''))).length;
  const kyc = kycOf(profile);
  const kpis = [['Live visits waiting', live.length, C.navy, C.frost], ['Async inbox', inbox.length, C.glacier, C.navy], ['Completed', done, C.lemon, C.navy]];
  return (
    <div className="space-y-6">
      {kyc && !isApproved(kyc) ? (
        <Notice tone="warn"><strong>Verification status: {humanize(kyc)}.</strong> Add each state license with its certificate in the Licenses tab. Patients can book you in a state once our team approves it.</Notice>
      ) : null}
      <Notice tone="error">{err}</Notice>
      <div className="grid grid-cols-3 gap-3">
        {kpis.map(([k, v, bg, fg], i) => (
          <Reveal key={k} delay={i * 0.08}>
            <div className="rounded-3xl p-5" style={{ backgroundColor: bg, color: fg }}>
              <p className="text-4xl font-light leading-none sm:text-5xl" style={{ fontFamily: SERIF }}><LiveNumber value={v} /></p>
              <p className="mt-2 text-xs font-semibold sm:text-sm">{k}</p>
            </div>
          </Reveal>
        ))}
      </div>

      <section>
        <SectionHead title="Live video queue" sub="Scheduled visits, soonest first." />
        <div className="space-y-3">
          {!live.length ? <Empty icon={Video} title="No live visits waiting" body="New bookings appear here as patients schedule." /> : null}
          {live.map((a, i) => <ApptRow key={apptId(a) ?? i} a={a} i={i} onOpen={onOpen} />)}
        </div>
      </section>
      <section>
        <SectionHead title="Async express inbox" sub="No-video consults. Read the English brief and reply in the chat." />
        <div className="space-y-3">
          {!inbox.length ? <Empty icon={Languages} title="Inbox is clear" body="Express consults from patients show up here." /> : null}
          {inbox.map((a, i) => <ApptRow key={apptId(a) ?? i} a={a} i={i} onOpen={onOpen} />)}
        </div>
      </section>
    </div>
  );
}

/* --------------------------------------------------------------- VIDEO */

function VideoPane({ id, asyncV }) {
  const [url, setUrl] = useState(null);
  const [err, setErr] = useState('');
  const [audio, setAudio] = useState(false);
  const [loading, setLoading] = useState(!asyncV);

  useEffect(() => {
    if (asyncV) return undefined;
    let live = true;
    setLoading(true);
    apiFetch(`/appointments/${id}/video-room`)
      .then((d) => { if (live) setUrl(d && (d.video_room_url ?? d.url ?? d.join_url ?? d.room_url) || null); })
      .catch((e) => { if (live) setErr(errText(e)); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [id, asyncV]);

  const src = url ? `${url}${url.includes('#') ? '&' : '#'}${audio ? 'config.startAudioOnly=true&config.startWithVideoMuted=true' : 'config.startAudioOnly=false'}` : null;

  if (asyncV) return <Notice tone="info">This is an async express consult. There is no video room. Use the chat on the right.</Notice>;
  return (
    <div className="overflow-hidden rounded-[1.75rem]" style={{ backgroundColor: C.navy }}>
      <div className="flex items-center justify-between gap-3 px-4 py-3" style={{ color: C.frost }}>
        <span className="inline-flex items-center gap-2 text-sm font-semibold"><Video className="h-4 w-4" style={{ color: C.glacier }} /> Video room</span>
        <button type="button" onClick={() => setAudio((v) => !v)} aria-pressed={audio} className="inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors" style={{ backgroundColor: audio ? C.lemon : 'rgba(238,244,252,0.12)', color: audio ? C.navy : C.frost }}>
          <Headphones className="h-3.5 w-3.5" /> Audio only {audio ? 'on' : 'off'}
        </button>
      </div>
      <div className="relative aspect-video w-full" style={{ backgroundColor: C.navy950 }}>
        {loading ? <div className="absolute inset-0 grid place-items-center text-sm" style={{ color: 'rgba(238,244,252,0.7)' }}>Opening the room...</div> : null}
        {src ? <iframe key={src} title="Video visit" src={src} allow="camera; microphone; fullscreen; display-capture; autoplay" className="absolute inset-0 h-full w-full border-0" /> : null}
        {!loading && !src ? <div className="absolute inset-0 grid place-items-center p-6 text-center text-sm" style={{ color: 'rgba(238,244,252,0.7)' }}>{err || 'The video room is not available yet.'}</div> : null}
      </div>
    </div>
  );
}

/* --------------------------------------------------------------- CHART */

const ORDER = [
  [/allerg/i, 'Allergies', 'coral'],
  [/medic|drug|^rx/i, 'Active medications', 'glacier'],
  [/pharm/i, 'Preferred pharmacy', 'soft'],
  [/vital/i, 'Recent vitals and flags', 'lemon'],
  [/lab/i, 'Uploaded labs', 'soft'],
];
const HIDE = /brief|^id$|_id$|created|updated|appointment|token|password/i;

function ChartPane({ ctx, loading, err }) {
  const [docErr, setDocErr] = useState('');
  if (loading) return <Spinner label="Loading patient chart" />;
  const c = (ctx && (ctx.context ?? ctx.patient_context ?? ctx.chart)) || ctx || {};
  const aid = c?.appointment?.id ?? ctx?.appointment?.id;
  const docs = Array.isArray(c.documents) ? c.documents : Array.isArray(c.labs) ? c.labs : [];
  const flat = { ...(c.patient && typeof c.patient === 'object' ? c.patient : {}), ...c };
  const used = new Set(['documents', 'labs']);
  const sections = [];
  ORDER.forEach(([re, title, tone]) => {
    Object.entries(flat).forEach(([k, v]) => {
      if (used.has(k) || !re.test(k) || HIDE.test(k) || v == null || v === '' || (Array.isArray(v) && !v.length)) return;
      used.add(k);
      sections.push({ k, title: sections.some((s) => s.title === title) ? humanize(k) : title, tone, v });
    });
  });
  const facts = Object.entries(flat).filter(([k, v]) => !used.has(k) && !HIDE.test(k) && (typeof v === 'string' || typeof v === 'number') && String(v).length < 40 && v !== '');

  const viewDoc = async (doc) => {
    if (!aid) return;
    setDocErr('');
    try {
      const blob = await apiFetch(`/appointments/${aid}/documents/${doc.id}/file`, { responseType: 'blob' });
      const url = URL.createObjectURL(blob);
      const w = window.open(url, '_blank', 'noopener,noreferrer');
      if (!w) saveBlob(blob, doc.original_filename || 'patient-document.pdf');
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (e) { setDocErr(errText(e)); }
  };

  const downloadDoc = async (doc) => {
    if (!aid) return;
    setDocErr('');
    try {
      const blob = await apiFetch(`/appointments/${aid}/documents/${doc.id}/file`, { responseType: 'blob' });
      saveBlob(blob, doc.original_filename || 'patient-document.pdf');
    } catch (e) { setDocErr(errText(e)); }
  };

  return (
    <Card>
      <SectionHead title="Patient chart and documents" sub="Clinical profile and uploaded medical records (Old Rx, X-Rays, Scans, Labs)." />
      <Notice tone="error">{err || docErr}</Notice>
      {facts.length ? <div className="mb-4 flex flex-wrap gap-1.5">{facts.slice(0, 8).map(([k, v]) => <Chip key={k}>{humanize(k)}: {String(v)}</Chip>)}</div> : null}

      {/* Patient Uploaded Documents — View & Download */}
      <div className="mb-4 rounded-2xl border border-[#62A7EA]/40 bg-[#62A7EA]/10 p-4">
        <p className="mb-2.5 inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.14em] text-[#1E4FA8]">
          <FileText className="h-3.5 w-3.5" /> Patient Uploaded Documents ({docs.length})
        </p>
        {docs.length === 0 ? (
          <p className="text-xs text-[#0C1B48]/60">No prescriptions, X-rays, scans, or lab PDFs uploaded by this patient yet.</p>
        ) : (
          <div className="space-y-2">
            {docs.map((d) => (
              <div key={d.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white px-3 py-2.5 text-xs shadow-sm">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Chip tone="navy">{d.document_type || 'Report'}</Chip>
                    {d.appointment_id === aid ? <Chip tone="lemon">This Visit</Chip> : null}
                  </div>
                  <p className="mt-1 truncate font-semibold text-[#0C1B48]">{d.title || d.original_filename}</p>
                  <p className="truncate text-[0.7rem] text-[#0C1B48]/55">{d.original_filename}</p>
                </div>
                <div className="flex shrink-0 gap-1.5">
                  <Btn size="sm" variant="ghost" onClick={() => viewDoc(d)}><Eye className="h-3.5 w-3.5" /> View</Btn>
                  <Btn size="sm" variant="primary" onClick={() => downloadDoc(d)}><Download className="h-3.5 w-3.5" /></Btn>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {!sections.length && !err ? <p className="text-sm text-[#0C1B48]/55">No additional chart details on file yet.</p> : null}
      <div className="space-y-4">
        {sections.map((s, i) => (
          <motion.div key={s.k} initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.07, duration: 0.5, ease: EASE }} className="rounded-2xl p-4" style={{ backgroundColor: s.tone === 'coral' ? 'rgba(255,94,77,0.1)' : 'rgba(12,27,72,0.04)', border: s.tone === 'coral' ? '1px solid rgba(255,94,77,0.35)' : '1px solid rgba(12,27,72,0.08)' }}>
            <p className="mb-2 inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.14em]" style={{ color: s.tone === 'coral' ? '#C23B2B' : 'rgba(12,27,72,0.5)' }}>{s.tone === 'coral' ? <AlertTriangle className="h-3.5 w-3.5" /> : null}{s.title}</p>
            {Array.isArray(s.v) && s.v.every((x) => typeof x !== 'object') ? <div className="flex flex-wrap gap-1.5">{s.v.map((x) => <Chip key={String(x)} tone={s.tone}>{String(x)}</Chip>)}</div> : <div className="text-sm"><Pretty value={s.v} /></div>}
          </motion.div>
        ))}
      </div>
    </Card>
  );
}

/* ---------------------------------------------------- BRIEF AND CHAT */

function BriefChat({ id, appt, ctx }) {
  const { user } = useAuth();
  const [msgs, setMsgs] = useState(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const brief = grab(ctx, /brief/i) ?? grab(appt, /brief/i);

  const load = useCallback(async () => {
    try { setMsgs(pickList(await apiFetch(`/appointments/${id}/messages`), ['messages'])); } catch (e) { setErr(errText(e)); setMsgs((m) => m || []); }
  }, [id]);
  useEffect(() => { load(); const t = setInterval(load, 12000); return () => clearInterval(t); }, [load]);

  const send = async (e) => {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy(true); setErr('');
    try {
      const fd = new FormData();
      fd.append('text', text.trim());
      fd.append('language', 'English');
      await apiFetch(`/appointments/${id}/messages`, { method: 'POST', body: fd });
      setText('');
      await load();
    } catch (e2) { setErr(errText(e2)); } finally { setBusy(false); }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-2xl p-4" style={{ backgroundColor: C.navy, color: C.frost }}>
        <p className="mb-2 inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.14em]" style={{ color: C.glacier }}><ClipboardList className="h-3.5 w-3.5" /> Patient chief complaint</p>
        {brief ? <div className="text-sm leading-relaxed"><Pretty value={brief} /></div> : <p className="text-sm" style={{ color: 'rgba(238,244,252,0.65)' }}>{appt && appt.chief_complaint ? `Chief complaint: ${appt.chief_complaint}` : 'No complaint details entered yet.'}</p>}
      </div>

      {msgs == null ? <Spinner label="Opening chat" /> : (
        <div className="max-h-[20rem] space-y-3 overflow-y-auto rounded-2xl bg-[#0C1B48]/5 p-4">
          {!msgs.length ? <p className="py-4 text-center text-sm text-[#0C1B48]/55">No messages yet.</p> : null}
          {msgs.map((m, i) => {
            const mine = m.sender_role === 'doctor' || m.role === 'doctor' || m.from === 'doctor' || (m.sender_id != null && user && m.sender_id === user.id);
            const body = m.original_text ?? m.body ?? m.content ?? m.message ?? m.text;
            const en = m.english_brief ?? m.body_english ?? m.translated_body ?? m.translation;
            return (
              <motion.div key={m.id ?? i} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease: EASE }} className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
                <div className="max-w-[85%] rounded-2xl px-4 py-3 text-[0.93rem] leading-snug" style={{ backgroundColor: mine ? C.navy : '#fff', color: mine ? C.frost : C.navy }}>
                  <p>{body}</p>
                  {en && en !== body ? <p className="mt-1.5 border-t pt-1.5 text-sm opacity-80" style={{ borderColor: 'rgba(98,167,234,0.4)' }}>{en}</p> : null}
                  {m.attachment_url || m.photo_url || m.image_url || m.has_attachment ? <p className="mt-1.5 text-xs opacity-70">Photo attached</p> : null}
                  <p className="mt-1 text-[0.65rem] opacity-50">{fmtWhen(m.created_at ?? m.sent_at)}</p>
                </div>
              </motion.div>
            );
          })}
        </div>
      )}
      <form onSubmit={send} className="space-y-2">
        <Textarea value={text} onChange={(e) => setText(e.target.value)} placeholder="Write a direct message to the patient..." className="min-h-[5rem]" />
        <Btn type="submit" variant="primary" size="sm" loading={busy} className="ml-auto flex"><Send className="h-4 w-4" /> Send reply</Btn>
      </form>
      <Notice tone="error">{err}</Notice>
    </div>
  );
}

/* ---------------------------------------------------------------- SCRIBE */

const SOAP = [['S', 'subjective', 'Subjective'], ['O', 'objective', 'Objective'], ['A', 'assessment', 'Assessment'], ['P', 'plan', 'Plan']];

function Scribe({ id }) {
  const [transcript, setTranscript] = useState('');
  const [busy, setBusy] = useState(false);
  const [signing, setSigning] = useState(false);
  const [err, setErr] = useState('');
  const [note, setNote] = useState(null);
  const [instructions, setInstructions] = useState('');
  const [codes, setCodes] = useState([]);
  const [signed, setSigned] = useState(false);

  const generate = async () => {
    setBusy(true); setErr(''); setSigned(false);
    try {
      const res = await apiFetch(`/appointments/${id}/soap-note/generate`, {
        method: 'POST',
        body: JSON.stringify({ visit_notes_or_transcript: transcript }),
      });
      const n = (res && (res.soap_note ?? res.soap ?? res.note ?? res.draft)) || res || {};
      const next = {};
      SOAP.forEach(([short, key]) => { next[key] = toText(n[key] ?? n[short] ?? n[key.toUpperCase()] ?? ''); });
      setNote(next);
      setInstructions(toText(n.patient_instructions_en ?? n.patient_instructions ?? (res && res.patient_instructions_en) ?? next.plan ?? 'Follow clinician care plan and seek emergency care if symptoms worsen.'));
      const icd = n.icd10_codes ?? n.icd_10_codes ?? n.icd10 ?? n.diagnoses ?? (res && (res.icd10_codes ?? res.icd_10_codes)) ?? [];
      setCodes((Array.isArray(icd) ? icd : [icd]).filter(Boolean).map((c) => (typeof c === 'string' ? { code: c, text: '' } : { code: c.code ?? c.icd10 ?? '', text: c.description ?? c.text ?? c.name ?? '' })));
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };

  const sign = async () => {
    setSigning(true); setErr('');
    try {
      const icd = codes.map((c) => c.code).filter(Boolean);
      await apiFetch(`/appointments/${id}/soap-note/sign`, {
        method: 'PUT',
        body: JSON.stringify({
          subjective: note.subjective || 'Reported symptoms reviewed.',
          objective: note.objective || 'Telehealth visual and history assessment completed.',
          assessment: note.assessment || 'Clinical assessment documented.',
          plan: note.plan || 'Treatment plan discussed with patient.',
          icd10_codes: icd,
          patient_instructions_en: (instructions || note.plan || 'Follow clinician care plan and call 911 if emergency symptoms develop.').trim(),
        }),
      });
      setSigned(true);
    } catch (e) { setErr(errText(e)); } finally { setSigning(false); }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-2xl p-5" style={{ background: 'linear-gradient(135deg,#0C1B48,#1B3A86)', color: C.frost }}>
        <p className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.14em]" style={{ color: C.glacier }}><Sparkles className="h-3.5 w-3.5" /> AI medical scribe</p>
        <p className="mt-2 text-sm leading-relaxed" style={{ color: 'rgba(238,244,252,0.75)' }}>One click drafts the SOAP note, ICD-10 codes, and patient care instructions. You review, edit, and sign.</p>
        <Textarea value={transcript} onChange={(e) => setTranscript(e.target.value)} placeholder="Optional clinician notes or visit transcript for the AI scribe..." className="mt-3 min-h-[4rem] bg-white/95 text-[#0C1B48]" />
        <Btn variant="lemon" className="mt-4" loading={busy} onClick={generate}><Sparkles className="h-4 w-4" /> {note ? 'Regenerate note' : 'Generate SOAP note'}</Btn>
      </div>
      <Notice tone="error">{err}</Notice>

      <AnimatePresence>
        {note ? (
          <motion.div initial={{ opacity: 0, y: 18 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.5, ease: EASE }} className="space-y-4">
            {SOAP.map(([short, key, label], i) => (
              <motion.div key={key} initial={{ opacity: 0, x: -16 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: i * 0.1, duration: 0.5, ease: EASE }}>
                <Field label={`${short} - ${label}`}>
                  <Textarea value={note[key]} onChange={(e) => { setSigned(false); setNote({ ...note, [key]: e.target.value }); }} className="min-h-[6rem]" />
                </Field>
              </motion.div>
            ))}
            <Field label="Patient care instructions (English — auto-translated for bilingual patients)">
              <Textarea value={instructions} onChange={(e) => { setSigned(false); setInstructions(e.target.value); }} className="min-h-[5rem]" required />
            </Field>
            <div>
              <p className="mb-2 text-[0.78rem] font-semibold tracking-wide text-[#0C1B48]/70">ICD-10 codes</p>
              <div className="flex flex-wrap gap-2">
                {!codes.length ? <span className="text-sm text-[#0C1B48]/50">No codes suggested.</span> : null}
                {codes.map((c, i) => (
                  <span key={`${c.code}-${i}`} className="inline-flex items-center gap-2 rounded-full bg-[#F2EA1E]/60 py-1 pl-3 pr-1.5 text-sm font-semibold">
                    {c.code}{c.text ? <span className="font-normal opacity-70">{c.text}</span> : null}
                    <button type="button" onClick={() => { setSigned(false); setCodes(codes.filter((_, k) => k !== i)); }} aria-label={`Remove ${c.code}`} className="grid h-5 w-5 place-items-center rounded-full bg-[#0C1B48]/10 text-xs hover:bg-[#0C1B48]/20">x</button>
                  </span>
                ))}
              </div>
            </div>
            {signed ? <Notice tone="ok"><strong>Note signed.</strong> It is now part of the visit record.</Notice> : null}
            <Btn variant="primary" size="lg" loading={signing} disabled={signed} onClick={sign} className="w-full"><FileSignature className="h-5 w-5" /> {signed ? 'Signed' : 'Review complete, sign note'}</Btn>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

/* ------------------------------------------------------------------ RX */

const ALERT = /allerg|interact|generic|cost|saver|audit|sb.?1188|texas|warning|alert/i;
const ID_KEYS = /^(id|rx_id|prescription_id|appointment_id|patient_id|doctor_id|created_at|updated_at)$/i;
const alertTone = (k) => (/allerg/i.test(k) ? ['rgba(255,94,77,0.12)', 'rgba(255,94,77,0.4)', '#9E2A1C'] : /interact/i.test(k) ? ['rgba(242,234,30,0.28)', 'rgba(217,208,18,0.7)', C.navy] : /generic|cost|saver/i.test(k) ? ['rgba(98,167,234,0.18)', 'rgba(98,167,234,0.55)', '#173F86'] : ['rgba(12,27,72,0.05)', 'rgba(12,27,72,0.15)', C.navy]);
const rxIdOf = (r) => r.id ?? r.rx_id ?? r.prescription_id;
const isSigned = (r) => /sign/i.test(String(r.status || '')) || !!r.signed_at || r.signed === true;

function RxCard({ rx, apptId: aid, onChanged }) {
  const [busy, setBusy] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [err, setErr] = useState('');
  const [form, setForm] = useState(() => ({
    medication_name: rx.medication_name ?? rx.medication ?? rx.drug_name ?? rx.name ?? '',
    generic_name: rx.generic_name ?? '',
    dosage: rx.dosage ?? 'As directed',
    frequency: rx.frequency ?? 'Once daily',
    duration_days: Number(rx.duration_days ?? 7),
    quantity: Number(rx.quantity ?? 14),
    refills: Number(rx.refills ?? 0),
    instructions_en: rx.instructions_en ?? rx.instructions ?? 'Take as directed by your physician.',
    override_allergy_warning: false,
  }));
  const rid = rxIdOf(rx);
  const signed = isSigned(rx);
  const alerts = Object.entries(rx).filter(([k, v]) => ALERT.test(k) && v != null && v !== '' && v !== false && !(Array.isArray(v) && !v.length));
  const hasAllergyAlert = alerts.some(([k]) => /allerg/i.test(k));
  const alertKeys = new Set(alerts.map(([k]) => k));
  const rest = Object.entries(rx).filter(([k, v]) => !alertKeys.has(k) && !ID_KEYS.test(k) && v != null && v !== '' && typeof v !== 'object');
  const title = form.medication_name || rx.medication_name || rx.medication || 'Draft prescription';

  const sign = async () => {
    setBusy(true); setErr('');
    try {
      await apiFetch(`/appointments/${aid}/prescriptions/${rid}/sign`, {
        method: 'POST',
        body: JSON.stringify({
          medication_name: form.medication_name.trim(),
          generic_name: form.generic_name.trim() || null,
          dosage: form.dosage.trim(),
          frequency: form.frequency.trim(),
          duration_days: Number(form.duration_days) || 7,
          quantity: Number(form.quantity) || 14,
          refills: Number(form.refills) || 0,
          instructions_en: form.instructions_en.trim(),
          override_allergy_warning: !!form.override_allergy_warning,
        }),
      });
      onChanged();
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  const delDraft = async () => {
    setBusy(true); setErr('');
    try {
      await apiFetch(`/appointments/${aid}/prescriptions/${rid}`, { method: 'DELETE' });
      onChanged();
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  const pdf = async () => {
    setPdfBusy(true); setErr('');
    try { saveBlob(await apiFetch(`/appointments/${aid}/prescriptions/${rid}/pdf`, { responseType: 'blob' }), `eRx-${rid}.pdf`); } catch (e) { setErr(errText(e)); } finally { setPdfBusy(false); }
  };

  return (
    <motion.div layout initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, ease: EASE }} className="rounded-[1.5rem] border border-[#0C1B48]/10 bg-white p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="grid h-11 w-11 place-items-center rounded-xl bg-[#F2EA1E]/60"><Pill className="h-5 w-5" /></span>
          <p className="text-[1.2rem]" style={{ fontFamily: SERIF }}>{String(title)}</p>
        </div>
        <Chip tone={signed ? 'glacier' : 'lemon'}>{signed ? <><ShieldCheck className="h-3 w-3" /> Signed eRx</> : <><Lock className="h-3 w-3" /> AI draft</>}</Chip>
      </div>
      {signed && rest.length ? <div className="mt-3 flex flex-wrap gap-1.5">{rest.slice(0, 8).map(([k, v]) => <Chip key={k}>{humanize(k)}: {String(v)}</Chip>)}</div> : null}
      {alerts.length ? (
        <div className="mt-4 space-y-2">
          {alerts.map(([k, v], i) => {
            const [bg, bd, fg] = alertTone(k);
            return (
              <motion.div key={k} initial={{ opacity: 0, x: -14 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.15 + i * 0.1, duration: 0.5, ease: EASE }} className="rounded-xl p-3 text-sm" style={{ backgroundColor: bg, border: `1px solid ${bd}`, color: fg }}>
                <p className="mb-1 inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider">{/allerg|interact/i.test(k) ? <AlertTriangle className="h-3.5 w-3.5" /> : <Check className="h-3.5 w-3.5" />}{humanize(k)}</p>
                <Pretty value={v} />
              </motion.div>
            );
          })}
        </div>
      ) : null}
      {!signed ? (
        <div className="mt-4 space-y-3 rounded-2xl bg-[#0C1B48]/5 p-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Medication name"><Input value={form.medication_name} onChange={(e) => setForm({ ...form, medication_name: e.target.value })} required /></Field>
            <Field label="Generic name"><Input value={form.generic_name} onChange={(e) => setForm({ ...form, generic_name: e.target.value })} /></Field>
            <Field label="Dosage"><Input value={form.dosage} onChange={(e) => setForm({ ...form, dosage: e.target.value })} required /></Field>
            <Field label="Frequency"><Input value={form.frequency} onChange={(e) => setForm({ ...form, frequency: e.target.value })} required /></Field>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <Field label="Days"><Input type="number" min="1" value={form.duration_days} onChange={(e) => setForm({ ...form, duration_days: e.target.value })} /></Field>
            <Field label="Qty"><Input type="number" min="1" value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })} /></Field>
            <Field label="Refills"><Input type="number" min="0" value={form.refills} onChange={(e) => setForm({ ...form, refills: e.target.value })} /></Field>
          </div>
          <Field label="Patient instructions (English)"><Textarea value={form.instructions_en} onChange={(e) => setForm({ ...form, instructions_en: e.target.value })} className="min-h-[4rem]" required /></Field>
          {hasAllergyAlert ? (
            <label className="flex items-center gap-2.5 rounded-xl bg-[#FF5E4D]/12 px-3 py-2 text-xs font-semibold text-[#9E2A1C]">
              <input type="checkbox" checked={form.override_allergy_warning} onChange={(e) => setForm({ ...form, override_allergy_warning: e.target.checked })} className="h-4 w-4 accent-[#FF5E4D]" />
              Clinician override: I have reviewed the allergy warning and confirm this prescription
            </label>
          ) : null}
        </div>
      ) : null}
      <div className="mt-4 flex flex-wrap gap-2">
        {!signed ? <Btn variant="lemon" loading={busy} onClick={sign}><FileSignature className="h-4 w-4" /> Approve and sign eRx</Btn> : null}
        {!signed ? <Btn variant="ghost" loading={busy} onClick={delDraft}><Trash2 className="h-4 w-4" /> Remove draft</Btn> : null}
        {signed ? <Btn variant="ghost" loading={pdfBusy} onClick={pdf}><Download className="h-4 w-4" /> Download eRx PDF</Btn> : null}
      </div>
      <div className="mt-3"><Notice tone="error">{err}</Notice></div>
    </motion.div>
  );
}

function RxPanel({ id }) {
  const [list, setList] = useState(null);
  const [hint, setHint] = useState('');
  const [busy, setBusy] = useState(false);
  const [showManual, setShowManual] = useState(false);
  const [mBusy, setMBusy] = useState(false);
  const [mForm, setMForm] = useState({
    medication_name: '',
    generic_name: '',
    dosage: '500 mg',
    frequency: 'Twice daily after food',
    duration_days: 5,
    quantity: 10,
    refills: 0,
    instructions_en: 'Take with a full glass of water after meals.',
  });
  const [err, setErr] = useState('');
  const load = useCallback(() => {
    apiFetch(`/appointments/${id}/prescriptions`)
      .then((d) => setList(pickList(d, ['prescriptions'])))
      .catch((e) => { setErr(errText(e)); setList([]); });
  }, [id]);
  useEffect(() => { load(); }, [load]);

  const draft = async () => {
    setBusy(true); setErr('');
    try {
      await apiFetch(`/appointments/${id}/prescriptions/draft`, {
        method: 'POST',
        body: JSON.stringify({ doctor_hint: hint.trim() }),
      });
      setHint('');
      load();
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };

  const addManual = async (e) => {
    e.preventDefault();
    if (!mForm.medication_name.trim()) { setErr('Enter a medication name.'); return; }
    setMBusy(true); setErr('');
    try {
      await apiFetch(`/appointments/${id}/prescriptions/manual`, {
        method: 'POST',
        body: JSON.stringify({
          medication_name: mForm.medication_name.trim(),
          generic_name: mForm.generic_name.trim() || null,
          dosage: mForm.dosage.trim(),
          frequency: mForm.frequency.trim(),
          duration_days: Number(mForm.duration_days) || 5,
          quantity: Number(mForm.quantity) || 10,
          refills: Number(mForm.refills) || 0,
          instructions_en: mForm.instructions_en.trim() || 'Take as directed by your physician.',
        }),
      });
      setMForm({
        medication_name: '',
        generic_name: '',
        dosage: '500 mg',
        frequency: 'Twice daily after food',
        duration_days: 5,
        quantity: 10,
        refills: 0,
        instructions_en: 'Take with a full glass of water after meals.',
      });
      setShowManual(false);
      load();
    } catch (e2) { setErr(errText(e2)); } finally { setMBusy(false); }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-start gap-3 rounded-2xl border border-[#F2EA1E] bg-[#F2EA1E]/25 p-4 text-sm">
        <Lock className="mt-0.5 h-4 w-4 shrink-0" />
        <p><strong>Doctor-only.</strong> Drafts are never shown to the patient. Add as many medicines as needed using Gemini AI or manually — only signed prescriptions appear in the patient record.</p>
      </div>
      <Field label="Medication or direction for Gemini AI (optional)">
        <Input value={hint} onChange={(e) => setHint(e.target.value)} placeholder="e.g., first-line antibiotic for UTI, or Cetirizine 10mg for allergies" />
      </Field>
      <div className="flex flex-wrap gap-2">
        <Btn variant="primary" loading={busy} onClick={draft}><Sparkles className="h-4 w-4" /> Draft Rx with AI</Btn>
        <Btn variant="ghost" onClick={() => setShowManual((v) => !v)}><Plus className="h-4 w-4" /> {showManual ? 'Close manual form' : 'Add medicine manually'}</Btn>
      </div>

      <AnimatePresence>
        {showManual && (
          <motion.form
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            onSubmit={addManual}
            className="space-y-3 rounded-2xl border border-[#0C1B48]/15 bg-white p-4"
          >
            <p className="text-sm font-semibold">Add another medicine (manual draft)</p>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Medication name"><Input value={mForm.medication_name} onChange={(e) => setMForm({ ...mForm, medication_name: e.target.value })} placeholder="e.g., Ibuprofen" required /></Field>
              <Field label="Generic name (optional)"><Input value={mForm.generic_name} onChange={(e) => setMForm({ ...mForm, generic_name: e.target.value })} placeholder="e.g., Ibuprofen" /></Field>
              <Field label="Dosage"><Input value={mForm.dosage} onChange={(e) => setMForm({ ...mForm, dosage: e.target.value })} required /></Field>
              <Field label="Frequency"><Input value={mForm.frequency} onChange={(e) => setMForm({ ...mForm, frequency: e.target.value })} required /></Field>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <Field label="Days"><Input type="number" min="1" value={mForm.duration_days} onChange={(e) => setMForm({ ...mForm, duration_days: e.target.value })} /></Field>
              <Field label="Qty"><Input type="number" min="1" value={mForm.quantity} onChange={(e) => setMForm({ ...mForm, quantity: e.target.value })} /></Field>
              <Field label="Refills"><Input type="number" min="0" value={mForm.refills} onChange={(e) => setMForm({ ...mForm, refills: e.target.value })} /></Field>
            </div>
            <Field label="Patient instructions"><Textarea value={mForm.instructions_en} onChange={(e) => setMForm({ ...mForm, instructions_en: e.target.value })} className="min-h-[4rem]" required /></Field>
            <div className="flex justify-end gap-2">
              <Btn variant="ghost" size="sm" onClick={() => setShowManual(false)}>Cancel</Btn>
              <Btn type="submit" variant="primary" size="sm" loading={mBusy}><Plus className="h-4 w-4" /> Add to visit Rx</Btn>
            </div>
          </motion.form>
        )}
      </AnimatePresence>

      <Notice tone="error">{err}</Notice>
      {list == null ? <Spinner label="Checking prescriptions" /> : !list.length ? <Empty icon={Pill} title="No prescriptions yet" body="Generate an AI draft or add medicines manually, then review and sign." /> : (
        <div className="space-y-4">{list.map((r, i) => <RxCard key={rxIdOf(r) ?? i} rx={r} apptId={id} onChanged={load} />)}</div>
      )}
    </div>
  );
}

function Room({ appt }) {
  const id = apptId(appt);
  const asyncV = isAsync(appt);
  const [ctx, setCtx] = useState(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [sec, setSec] = useState('brief');

  useEffect(() => {
    let live = true;
    setLoading(true);
    apiFetch(`/appointments/${id}/patient-context`)
      .then((d) => { if (live) setCtx(d); })
      .catch((e) => { if (live) setErr(errText(e)); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [id]);

  return (
    <div className="grid gap-6 xl:grid-cols-[1.05fr_1fr]">
      <div className="space-y-5">
        <VideoPane id={id} asyncV={asyncV} />
        <ChartPane ctx={ctx} loading={loading} err={err} />
      </div>
      <div className="xl:sticky xl:top-8 xl:self-start">
        <Card>
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-[1.4rem] font-light leading-tight" style={{ fontFamily: SERIF }}>{patientName(appt)}</p>
              <p className="text-sm text-[#0C1B48]/60">{apptWhen(appt) ? fmtWhen(apptWhen(appt)) : 'Async express consult'}{appt.chief_complaint ? ` - ${appt.chief_complaint}` : ''}</p>
            </div>
            <Chip tone={statusTone(appt.status)}>{humanize(appt.status || 'scheduled')}</Chip>
          </div>
          <Seg id="room" value={sec} onChange={setSec} options={[{ value: 'brief', label: 'Complaint and chat' }, { value: 'scribe', label: 'AI scribe' }, { value: 'rx', label: 'Prescriptions (Rx)' }]} className="mb-5" />
          <AnimatePresence mode="wait">
            <motion.div key={sec} initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.35, ease: EASE }}>
              {sec === 'brief' ? <BriefChat id={id} appt={appt} ctx={ctx} /> : null}
              {sec === 'scribe' ? <Scribe id={id} /> : null}
              {sec === 'rx' ? <RxPanel id={id} /> : null}
            </motion.div>
          </AnimatePresence>
        </Card>
      </div>
    </div>
  );
}

function ConsultTab({ appts, selected, setSelected }) {
  if (appts == null) return <Spinner label="Loading visits" />;
  const appt = appts.find((a) => String(apptId(a)) === String(selected));
  const sorted = [...appts].sort((a, b) => Number(isDone(a)) - Number(isDone(b)));
  return (
    <div className="space-y-6">
      <Card>
        <Field label="Visit">
          <Select value={selected || ''} onChange={(e) => setSelected(e.target.value || null)}>
            <option value="">Choose an appointment to open</option>
            {sorted.map((a) => <option key={apptId(a)} value={apptId(a)}>{patientName(a)} - {apptWhen(a) ? fmtWhen(apptWhen(a)) : 'Async express'} ({humanize(a.status || 'scheduled')})</option>)}
          </Select>
        </Field>
      </Card>
      {!appt ? <Empty icon={Video} title="No appointment selected" body="Choose an appointment above, or open one from your queue." /> : <Room key={apptId(appt)} appt={appt} />}
    </div>
  );
}

/* ------------------------------------------------------------- LICENSES */

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const dayName = (d) => {
  if (typeof d === 'number') return DAYS[((d % 7) + 7) % 7];
  const s = String(d || '');
  const hit = DAYS.find((x) => x.toLowerCase().startsWith(s.toLowerCase().slice(0, 3)));
  return hit || s;
};
function normSchedule(a) {
  const rows = [];
  const push = (day, o) => {
    const start = o && (o.start ?? o.start_time ?? o.from ?? o.open);
    const end = o && (o.end ?? o.end_time ?? o.to ?? o.close);
    if (day != null && (start || end)) rows.push({ day: dayName(day), start: String(start || ''), end: String(end || '') });
  };
  if (Array.isArray(a)) a.forEach((o) => { if (o && typeof o === 'object') push(o.day ?? o.weekday ?? o.day_of_week, o); });
  else if (a && typeof a === 'object') Object.entries(a).forEach(([k, v]) => { (Array.isArray(v) ? v : [v]).forEach((o) => { if (o && typeof o === 'object') push(k, o); }); });
  return rows;
}

function LicenseForm({ onAdded }) {
  const { meta } = useAuth();
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ state: '', number: '', expires: '' });
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const submit = async (e) => {
    e.preventDefault();
    setErr('');
    if (!f.state) { setErr('Choose the state.'); return; }
    if (!f.expires) { setErr('Choose the license expiration date.'); return; }
    if (!file) { setErr('Attach the license certificate for this state.'); return; }
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append('state_code', f.state);
      fd.append('license_number', f.number.trim());
      fd.append('expiration_date', f.expires);
      fd.append('certificate_file', file);
      await apiFetch('/doctors/me/licenses', { method: 'POST', body: fd });
      setF({ state: '', number: '', expires: '' }); setFile(null); setOpen(false);
      onAdded();
    } catch (e2) { setErr(errText(e2)); } finally { setBusy(false); }
  };
  return (
    <div>
      <Btn variant={open ? 'ghost' : 'lemon'} onClick={() => setOpen((v) => !v)}><Plus className="h-4 w-4" style={{ transform: open ? 'rotate(45deg)' : 'none', transition: 'transform .3s' }} /> {open ? 'Cancel' : 'Add State Medical License'}</Btn>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.form onSubmit={submit} initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.5, ease: EASE }} className="overflow-hidden">
            <div className="mt-4 space-y-4 rounded-3xl bg-[#0C1B48]/5 p-5">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="State"><Select value={f.state} onChange={(e) => setF({ ...f, state: e.target.value })} required><option value="">Select state</option>{meta.us_states.map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}</Select></Field>
                <Field label="License number"><Input value={f.number} onChange={(e) => setF({ ...f, number: e.target.value })} required placeholder="A123456" /></Field>
                <Field label="Expiration date"><Input type="date" value={f.expires} onChange={(e) => setF({ ...f, expires: e.target.value })} required /></Field>
                <Field label="Certificate (PDF or image)"><input type="file" accept="application/pdf,image/*" onChange={(e) => setFile(e.target.files && e.target.files[0] ? e.target.files[0] : null)} className="block w-full cursor-pointer rounded-2xl border border-dashed border-[#0C1B48]/30 bg-white px-3 py-2.5 text-sm file:mr-3 file:rounded-full file:border-0 file:bg-[#0C1B48] file:px-4 file:py-1.5 file:text-sm file:font-semibold file:text-[#EEF4FC]" /></Field>
              </div>
              <Notice tone="error">{err}</Notice>
              <Btn type="submit" variant="primary" loading={busy}><Upload className="h-4 w-4" /> Upload license</Btn>
            </div>
          </motion.form>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

function LicensesTab() {
  const { meta } = useAuth();
  const [raw, setRaw] = useState(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [pErr, setPErr] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState(null);
  const [delBusy, setDelBusy] = useState(null);
  const [f, setF] = useState({ specialty: '', bio: '', timezone: '', live: '', express: '' });

  const load = useCallback(() => {
    apiFetch('/doctors/me').then((d) => {
      const p = (d && (d.doctor || d.profile)) || d || {};
      setRaw({ p, licenses: p.licenses ?? d.licenses ?? p.state_licenses ?? [], avail: p.availability ?? p.weekly_availability ?? p.schedule ?? d.availability });
      setF({
        specialty: p.specialty ?? '', bio: p.bio ?? '', timezone: p.timezone ?? meta.us_timezones[0],
        live: p.live_video_fee_usd ?? p.video_fee_usd ?? meta.default_live_video_fee_usd,
        express: p.async_express_fee_usd ?? p.async_fee_usd ?? meta.default_async_express_fee_usd,
      });
    }).catch((e) => { setErr(errText(e)); setRaw({ p: {}, licenses: [], avail: null }); });
  }, [meta]);
  useEffect(() => { load(); }, [load]);

  const save = async (e) => {
    e.preventDefault(); setSaving(true); setPErr(''); setMsg('');
    try {
      await apiFetch('/doctors/me', {
        method: 'PUT',
        body: JSON.stringify({
          specialty: f.specialty,
          bio: f.bio,
          timezone: f.timezone,
          live_video_fee_usd: Number(f.live),
          async_express_fee_usd: Number(f.express),
        }),
      });
      setMsg('Profile and fees saved.');
    } catch (e2) { setPErr(errText(e2)); } finally { setSaving(false); }
  };
  const del = async (lid) => {
    setDelBusy(lid); setErr('');
    try { await apiFetch(`/doctors/me/licenses/${lid}`, { method: 'DELETE' }); setConfirm(null); load(); } catch (e) { setErr(errText(e)); } finally { setDelBusy(null); }
  };

  if (raw == null) return <Spinner label="Loading your licenses" />;
  const lics = Array.isArray(raw.licenses) ? raw.licenses : [];
  const sched = normSchedule(raw.avail);
  const kyc = kycOf(raw.p);

  return (
    <div className="space-y-6">
      {kyc ? <Notice tone={isApproved(kyc) ? 'ok' : 'warn'}>Verification status: <strong>{humanize(kyc)}</strong></Notice> : null}
      <Notice tone="error">{err}</Notice>

      <Card>
        <SectionHead title="State medical licenses" sub={`${lics.length} on file. Each state needs its own certificate.`} right={<LicenseForm onAdded={load} />} />
        {!lics.length ? <Empty icon={BadgeCheck} title="No licenses yet" body="Add the first state you are licensed in to start receiving patients there." /> : null}
        <div className="space-y-3">
          {lics.map((l, i) => {
            const lid = l.id ?? l.license_id;
            const st = licStatus(l);
            const code = l.state ?? l.state_code ?? l.jurisdiction;
            const name = (meta.us_states.find((s) => s.code === code) || {}).name || code;
            return (
              <motion.div key={lid ?? i} initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(i, 8) * 0.05, duration: 0.5, ease: EASE }} className="flex flex-wrap items-center gap-4 rounded-2xl border border-[#0C1B48]/10 bg-white p-4">
                <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-[#0C1B48] text-sm font-semibold text-[#F2EA1E]">{code}</span>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold">{name}</p>
                  <p className="truncate text-sm text-[#0C1B48]/60">{l.license_number ?? l.number ?? 'License'}{l.expiration_date ?? l.expires_on ? ` - expires ${String(l.expiration_date ?? l.expires_on).slice(0, 10)}` : ''}</p>
                </div>
                <Chip tone={/approv|verif/i.test(st) ? 'glacier' : /reject/i.test(st) ? 'coral' : 'lemon'}>{humanize(st)}</Chip>
                {confirm === lid ? (
                  <span className="flex items-center gap-2"><Btn size="sm" variant="danger" loading={delBusy === lid} onClick={() => del(lid)}>Delete</Btn><Btn size="sm" variant="ghost" onClick={() => setConfirm(null)}>Keep</Btn></span>
                ) : (
                  <button type="button" onClick={() => setConfirm(lid)} aria-label={`Delete ${name} license`} className="grid h-10 w-10 place-items-center rounded-full text-[#0C1B48]/50 transition-colors hover:bg-[#FF5E4D]/15 hover:text-[#C23B2B]"><Trash2 className="h-4 w-4" /></button>
                )}
              </motion.div>
            );
          })}
        </div>
      </Card>

      <div className="grid gap-6 xl:grid-cols-2">
        <Card>
          <SectionHead title="Profile and fees" sub="What patients see when they pick you." />
          <form onSubmit={save} className="space-y-4">
            <Field label="Specialty"><Input value={f.specialty} onChange={(e) => setF({ ...f, specialty: e.target.value })} placeholder="Family Medicine" /></Field>
            <Field label="Bio"><Textarea value={f.bio} onChange={(e) => setF({ ...f, bio: e.target.value })} placeholder="A few lines about your practice" /></Field>
            <Field label="Time zone"><Select value={f.timezone} onChange={(e) => setF({ ...f, timezone: e.target.value })}>{meta.us_timezones.map((z) => <option key={z}>{z}</option>)}</Select></Field>
            <div className="grid grid-cols-2 gap-4">
              <Field label="Live video fee (USD)"><Input type="number" min="0" value={f.live} onChange={(e) => setF({ ...f, live: e.target.value })} /></Field>
              <Field label="Async express fee (USD)"><Input type="number" min="0" value={f.express} onChange={(e) => setF({ ...f, express: e.target.value })} /></Field>
            </div>
            <Notice tone="ok">{msg}</Notice>
            <Notice tone="error">{pErr}</Notice>
            <Btn type="submit" variant="primary" loading={saving}>Save profile and fees</Btn>
          </form>
        </Card>

        <Card>
          <SectionHead title="Weekly schedule" sub="Your open hours, in your time zone." />
          {!sched.length && !raw.avail ? <Empty icon={Clock} title="No schedule set" body="Your weekly availability appears here once it is configured." /> : null}
          {sched.length ? (
            <div className="space-y-2">
              {DAYS.map((d, i) => {
                const rows = sched.filter((r) => r.day === d);
                return (
                  <motion.div key={d} initial={{ opacity: 0, x: -14 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: i * 0.05, duration: 0.45, ease: EASE }} className="flex items-center gap-3 rounded-2xl px-4 py-2.5" style={{ backgroundColor: rows.length ? 'rgba(98,167,234,0.18)' : 'rgba(12,27,72,0.04)' }}>
                    <span className="w-24 text-sm font-semibold">{d}</span>
                    <span className="flex flex-wrap gap-1.5">{rows.length ? rows.map((r, k) => <Chip key={k} tone="navy">{r.start} - {r.end}</Chip>) : <span className="text-sm text-[#0C1B48]/40">Off</span>}</span>
                  </motion.div>
                );
              })}
            </div>
          ) : raw.avail ? <div className="text-sm"><Pretty value={raw.avail} /></div> : null}
        </Card>
      </div>
    </div>
  );
}

/* ---------------------------------------------------- RETELL AI CALLS */

function RetellCallsTab({ calls, err, onReload }) {
  const [selected, setSelected] = useState(null);
  const [busy, setBusy] = useState(false);
  const [actErr, setActErr] = useState('');

  const markReviewed = async (id) => {
    setBusy(true); setActErr('');
    try {
      const updated = await apiFetch(`/retell/calls/${id}/review`, { method: 'PUT' });
      setSelected(updated);
      if (onReload) onReload();
    } catch (e) { setActErr(errText(e)); } finally { setBusy(false); }
  };

  return (
    <div className="space-y-6">
      <Notice tone="error">{err || actErr}</Notice>
      <Card>
        <SectionHead
          title="Clinic voice reception calls"
          sub="When patients call the clinic through Retell AI, the call summary, booking intent, and transcript appear here for clinical review."
          right={<Btn size="sm" variant="ghost" onClick={onReload}>Refresh calls</Btn>}
        />
        {calls === null ? (
          <Spinner label="Loading Retell AI call logs" />
        ) : calls.length === 0 ? (
          <Empty icon={PhoneCall} title="No Retell AI calls logged yet" body="Patient clinic calls placed through Retell AI will automatically appear in this table." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-[#0C1B48]/12 text-[0.72rem] font-semibold uppercase tracking-[0.12em] text-[#0C1B48]/55">
                  <th className="py-3 pr-3">S.No</th>
                  <th className="py-3 pr-4">Date and time</th>
                  <th className="py-3 pr-4">Patient / Caller</th>
                  <th className="py-3 pr-4">State</th>
                  <th className="py-3 pr-4">Requested Care</th>
                  <th className="py-3 pr-4">Duration</th>
                  <th className="py-3 pr-4">Review</th>
                  <th className="py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#0C1B48]/8">
                {calls.map((c, idx) => (
                  <tr key={c.id} className="transition-colors hover:bg-[#EEF4FC]/70">
                    <td className="py-3.5 pr-3 font-semibold text-[#0C1B48]/55">{idx + 1}</td>
                    <td className="py-3.5 pr-4 text-xs font-medium">{fmtWhen(c.created_at)}</td>
                    <td className="py-3.5 pr-4">
                      <p className="font-semibold">{c.caller_name}</p>
                      <p className="text-xs text-[#0C1B48]/55">{c.caller_phone || 'Web call'}</p>
                    </td>
                    <td className="py-3.5 pr-4"><Chip tone="navy">{c.patient_state || 'US'}</Chip></td>
                    <td className="py-3.5 pr-4">
                      <p className="font-medium">{c.requested_condition || 'Clinic inquiry'}</p>
                      <p className="text-xs text-[#0C1B48]/55">{c.requested_specialty || ''}</p>
                    </td>
                    <td className="py-3.5 pr-4 text-xs">{c.duration_seconds}s</td>
                    <td className="py-3.5 pr-4">
                      <Chip tone={c.reviewed_by_doctor ? 'glacier' : 'lemon'}>
                        {c.reviewed_by_doctor ? 'Reviewed' : 'New Call'}
                      </Chip>
                    </td>
                    <td className="py-3.5 text-right">
                      <Btn size="sm" variant="primary" onClick={() => setSelected(c)}>
                        <Eye className="h-3.5 w-3.5" /> View Call
                      </Btn>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <AnimatePresence>
        {selected && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[100] flex items-center justify-center bg-[#060D2A]/70 p-4 "
            onClick={(e) => { if (e.target === e.currentTarget) setSelected(null); }}
          >
            <motion.div
              initial={{ opacity: 0, y: 20, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 10, scale: 0.98 }}
              className="relative flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-[2rem] border border-[#0C1B48]/15 bg-[#EEF4FC] text-[#0C1B48] shadow-2xl"
            >
              <div className="flex items-start justify-between gap-4 border-b border-[#0C1B48]/10 bg-white px-6 py-5">
                <div>
                  <h2 className="text-2xl font-light" style={{ fontFamily: SERIF }}>Retell AI Call — {selected.caller_name}</h2>
                  <p className="mt-1 text-xs text-[#0C1B48]/60">{fmtWhen(selected.created_at)} &middot; Call ID: {selected.retell_call_id}</p>
                </div>
                <button type="button" onClick={() => setSelected(null)} className="grid h-9 w-9 place-items-center rounded-full border border-[#0C1B48]/15 bg-[#EEF4FC]">
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="space-y-4 overflow-y-auto p-6">
                <div className="flex flex-wrap gap-2">
                  <Chip tone="navy">State: {selected.patient_state || 'US'}</Chip>
                  <Chip tone="glacier">{selected.requested_condition || 'General'}</Chip>
                  {selected.preferred_time_note ? <Chip tone="lemon">Prefers: {selected.preferred_time_note}</Chip> : null}
                </div>
                <Card>
                  <p className="text-xs font-semibold uppercase tracking-wider text-[#1E4FA8]">Voice Call Summary</p>
                  <p className="mt-2 text-sm leading-relaxed">{selected.call_summary}</p>
                </Card>
                <Card>
                  <p className="text-xs font-semibold uppercase tracking-wider text-[#0C1B48]/55">Full Call Transcript</p>
                  <pre className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-[#0C1B48]/85">{selected.transcript || 'No transcript recorded.'}</pre>
                </Card>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <Chip tone={selected.reviewed_by_doctor ? 'glacier' : 'lemon'}>
                    {selected.reviewed_by_doctor ? 'Reviewed by clinician' : 'Awaiting doctor review'}
                  </Chip>
                  {!selected.reviewed_by_doctor ? (
                    <Btn variant="primary" loading={busy} onClick={() => markReviewed(selected.id)}>
                      <CheckCircle2 className="h-4 w-4" /> Mark as Reviewed
                    </Btn>
                  ) : (
                    <Btn variant="ghost" onClick={() => setSelected(null)}>Close</Btn>
                  )}
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/* ----------------------------------------------------- SUPPORT TICKETS */

function DoctorTicketsTab() {
  const [list, setList] = useState(null);
  const [subject, setSubject] = useState('');
  const [category, setCategory] = useState('Booking / Scheduling');
  const [description, setDescription] = useState('');
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const fRef = React.useRef(null);

  const load = useCallback(() => {
    apiFetch('/tickets/mine')
      .then((d) => setList(d.tickets || []))
      .catch((e) => { setErr(errText(e)); setList([]); });
  }, []);
  useEffect(() => { load(); }, [load]);

  const submit = async (e) => {
    e.preventDefault();
    if (!subject.trim() || !description.trim()) { setErr('Enter an issue title and description.'); return; }
    setBusy(true); setErr(''); setMsg('');
    try {
      const fd = new FormData();
      fd.append('subject', subject.trim());
      fd.append('category', category);
      fd.append('description', description.trim());
      if (file) fd.append('file', file);
      await apiFetch('/tickets', { method: 'POST', body: fd });
      setSubject(''); setDescription(''); setFile(null);
      if (fRef.current) fRef.current.value = '';
      setMsg('Ticket sent to System Admin.');
      load();
    } catch (e2) { setErr(errText(e2)); } finally { setBusy(false); }
  };

  return (
    <div className="space-y-6">
      <Card>
        <SectionHead title="Raise a ticket to System Admin" sub="Attach a screenshot or PDF of the error if helpful." />
        <form onSubmit={submit} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Issue title"><Input value={subject} onChange={(e) => setSubject(e.target.value)} required placeholder="e.g., Patient booking not showing in queue" /></Field>
            <Field label="Category">
              <Select value={category} onChange={(e) => setCategory(e.target.value)}>
                <option>Booking / Scheduling</option>
                <option>Video / Chat</option>
                <option>Prescriptions (Rx)</option>
                <option>Platform Bug</option>
                <option>Account / License</option>
              </Select>
            </Field>
          </div>
          <Field label="Describe the issue">
            <Textarea value={description} onChange={(e) => setDescription(e.target.value)} required placeholder="Explain what happened and what you expected to see..." />
          </Field>
          <input ref={fRef} type="file" accept=".pdf,image/*" className="hidden" onChange={(e) => setFile(e.target.files?.[0] || null)} />
          <div className="flex flex-wrap items-center gap-3">
            <Btn size="sm" variant="ghost" onClick={() => fRef.current?.click()}><Upload className="h-4 w-4" /> {file ? file.name.slice(0, 26) : 'Attach screenshot or PDF'}</Btn>
            <Btn type="submit" variant="primary" loading={busy}><Send className="h-4 w-4" /> Submit ticket</Btn>
          </div>
          <Notice tone="ok">{msg}</Notice>
          <Notice tone="error">{err}</Notice>
        </form>
      </Card>

      <Card>
        <SectionHead title="My raised tickets" sub="Admin responses and resolution status appear below." />
        {list == null ? <Spinner label="Loading your tickets" /> : list.length === 0 ? (
          <Empty icon={LifeBuoy} title="No tickets submitted" body="If you run into any issue, raise a ticket above." />
        ) : (
          <div className="space-y-3">
            {list.map((t) => (
              <div key={t.id} className="rounded-2xl border border-[#0C1B48]/10 bg-[#EEF4FC]/60 p-4 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-semibold">{t.ticket_number} &middot; {t.subject}</p>
                  <Chip tone={t.status === 'resolved' ? 'glacier' : 'lemon'}>{humanize(t.status)}</Chip>
                </div>
                <p className="mt-1.5 text-[#0C1B48]/75">{t.description}</p>
                {t.admin_response ? (
                  <div className="mt-3 rounded-xl bg-white p-3 text-xs">
                    <p className="font-semibold text-[#1E4FA8]">System Admin response:</p>
                    <p className="mt-1">{t.admin_response}</p>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}

/* ----------------------------------------------------------------- PAGE */

export default function DoctorPortal() {
  const [tab, setTab] = useState('queue');
  const [appts, setAppts] = useState(null);
  const [calls, setCalls] = useState(null);
  const [callsErr, setCallsErr] = useState('');
  const [err, setErr] = useState('');
  const [profile, setProfile] = useState(null);
  const [selected, setSelected] = useState(null);
  const t = TABS.find((x) => x.id === tab) || TABS[0];

  const loadCalls = useCallback(() => {
    apiFetch('/retell/calls')
      .then((d) => setCalls(pickList(d, ['calls'])))
      .catch((e) => { setCallsErr(errText(e)); setCalls([]); });
  }, []);

  useEffect(() => { document.title = 'Doctor workspace | US Telemedicine'; }, []);
  useEffect(() => {
    apiFetch('/appointments').then((d) => setAppts(pickList(d, ['appointments']))).catch((e) => { setErr(errText(e)); setAppts([]); });
    apiFetch('/doctors/me').then((d) => setProfile((d && (d.doctor || d.profile)) || d || {})).catch(() => setProfile({}));
    loadCalls();
  }, [loadCalls]);

  const tabs = useMemo(
    () =>
      TABS.map((x) => {
        if (x.id === 'queue' && appts) return { ...x, badge: appts.filter((a) => !isDone(a)).length || undefined };
        if (x.id === 'retell' && calls) return { ...x, badge: calls.filter((c) => !c.reviewed_by_doctor).length || undefined };
        return x;
      }),
    [appts, calls]
  );

  return (
    <PortalShell role="doctor" tabs={tabs} active={tab} onChange={setTab} title={t.heading} subtitle={t.subtitle}>
      {tab === 'queue' && <QueueTab appts={appts} err={err} profile={profile} onOpen={(id) => { setSelected(String(id)); setTab('consult'); }} />}
      {tab === 'consult' && <ConsultTab appts={appts} selected={selected} setSelected={setSelected} />}
      {tab === 'licenses' && <LicensesTab />}
      {tab === 'retell' && <RetellCallsTab calls={calls} err={callsErr} onReload={loadCalls} />}
      {tab === 'tickets' && <DoctorTicketsTab />}
    </PortalShell>
  );
}
