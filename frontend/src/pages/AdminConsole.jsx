import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  BadgeCheck, Check, CheckCircle2, DollarSign, Download, Eye, FileSearch,
  LifeBuoy, Lock, PhoneCall, RefreshCw, ScrollText, Send, ShieldCheck, X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { errText, fmtWhen, humanize, nameOf, pickList, saveBlob, sendFlexible } from '../lib/flex';
import PortalShell from '../components/PortalShell';
import LiveNumber from '../components/fx/LiveNumber';
import { Btn, C, Card, Chip, Empty, Field, Input, Notice, Pretty, SectionHead, Seg, SERIF, Select, Spinner, Textarea } from '../components/ui/kit';
import { EASE } from '../lib/fx';

const TABS = [
  { id: 'kyc', label: 'Doctor KYC and certificates', short: 'KYC', icon: BadgeCheck, heading: 'Doctor verification', subtitle: 'Verify 50-state medical board licenses and control which doctors are active per US state.' },
  { id: 'rbac', label: 'Role access and workflows', short: 'Roles', icon: Lock, heading: 'Role-based access control', subtitle: 'Manage module visibility for doctors, patients, and system staff. Patient clinical data stays restricted from System Admin.' },
  { id: 'tickets', label: 'Support tickets', short: 'Tickets', icon: LifeBuoy, heading: 'Support tickets', subtitle: 'Review technical issues raised by doctors and users, inspect attachments, and send resolution updates.' },
  { id: 'retell', label: 'Retell AI call costs', short: 'Call Costs', icon: PhoneCall, heading: 'Retell AI call spend', subtitle: 'Monitor per-call, weekly, monthly, and total Retell AI voice reception spend.' },
  { id: 'audit', label: 'Audit and revenue', short: 'Audit', icon: ScrollText, heading: 'Audit ledger and revenue', subtitle: 'Filterable HIPAA login/action logs with SHA-256 verification, plus platform revenue and commission reporting.' },
];

const usd = (v) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(Number(v || 0));
const statusTone = (s) => (/approv|verif|valid|ok|active|resolv|paid/i.test(String(s)) && !/pending|unverif/i.test(String(s)) ? 'glacier' : /reject|denied|invalid/i.test(String(s)) ? 'coral' : 'lemon');

const reviewBodies = (decision, note) => [{ decision: decision === 'approved' ? 'approved' : 'rejected', reason: note || null }];

function ReviewActions({ onReview, busy }) {
  const [mode, setMode] = useState(false);
  const [note, setNote] = useState('');
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <Btn size="sm" variant="glacier" loading={busy === 'approved'} onClick={() => onReview('approved', '')}><Check className="h-3.5 w-3.5" /> Approve</Btn>
        <Btn size="sm" variant="ghost" onClick={() => setMode((v) => !v)}><X className="h-3.5 w-3.5" /> Reject</Btn>
      </div>
      {mode && (
        <div className="flex flex-wrap gap-2 pt-1">
          <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Rejection reason" className="min-w-[11rem] flex-1 !py-2 !text-sm" />
          <Btn size="sm" variant="danger" loading={busy === 'rejected'} disabled={note.trim().length < 3} onClick={() => onReview('rejected', note.trim())}>Confirm</Btn>
        </div>
      )}
    </div>
  );
}

/* ----------------------------------------------------- 1. DOCTOR KYC */

function KycTab() {
  const [list, setList] = useState(null);
  const [statusFilter, setStatusFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [busyMap, setBusyMap] = useState({});
  const [err, setErr] = useState('');

  const load = useCallback(() => {
    apiFetch('/admin/doctors/kyc')
      .then((d) => setList(pickList(d, ['doctors'])))
      .catch((e) => { setErr(errText(e)); setList([]); });
  }, []);
  useEffect(() => { load(); }, [load]);

  const viewCert = async (lid) => {
    setErr('');
    try {
      const blob = await apiFetch(`/admin/licenses/${lid}/certificate`, { responseType: 'blob' });
      const url = URL.createObjectURL(blob);
      const w = window.open(url, '_blank', 'noopener,noreferrer');
      if (!w) saveBlob(blob, `license-${lid}.pdf`);
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (e) { setErr(errText(e)); }
  };

  const reviewLic = async (lid, decision, note) => {
    setBusyMap((b) => ({ ...b, [lid]: decision })); setErr('');
    try {
      await sendFlexible(`/admin/licenses/${lid}/review`, 'PUT', reviewBodies(decision, note));
      load();
    } catch (e) { setErr(errText(e)); } finally { setBusyMap((b) => ({ ...b, [lid]: null })); }
  };

  const filtered = useMemo(() => {
    return (list || []).filter((d) => {
      if (statusFilter !== 'all' && String(d.kyc_status).toLowerCase() !== statusFilter) return false;
      if (search.trim()) {
        const q = search.toLowerCase();
        const hay = `${d.full_name} ${d.email} ${d.npi_number} ${d.specialty}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [list, statusFilter, search]);

  if (list == null) return <Spinner label="Loading doctor credentials" />;
  const pendingLicenses = list.reduce((n, d) => n + (d.state_licenses || []).filter((l) => l.verification_status === 'pending').length, 0);
  const approvedDoctors = list.filter((d) => d.kyc_status === 'approved').length;

  return (
    <div className="space-y-6">
      <Notice tone="error">{err}</Notice>
      <div className="grid gap-4 sm:grid-cols-3">
        <Card><p className="text-xs font-semibold uppercase tracking-wider text-[#0C1B48]/55">Total doctors</p><p className="mt-2 text-4xl font-light" style={{ fontFamily: SERIF }}><LiveNumber value={list.length} /></p></Card>
        <Card><p className="text-xs font-semibold uppercase tracking-wider text-[#0C1B48]/55">Approved doctors</p><p className="mt-2 text-4xl font-light text-[#1E4FA8]" style={{ fontFamily: SERIF }}><LiveNumber value={approvedDoctors} /></p></Card>
        <Card><p className="text-xs font-semibold uppercase tracking-wider text-[#0C1B48]/55">Licenses awaiting review</p><p className="mt-2 text-4xl font-light" style={{ fontFamily: SERIF }}><LiveNumber value={pendingLicenses} /></p></Card>
      </div>

      <Card>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Search doctor / NPI / specialty" className="sm:col-span-2">
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Type doctor name, email, or 10-digit NPI..." />
          </Field>
          <Field label="KYC status">
            <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="all">All statuses</option>
              <option value="pending">Pending review</option>
              <option value="approved">Approved</option>
              <option value="rejected">Rejected</option>
            </Select>
          </Field>
        </div>
      </Card>

      {filtered.length === 0 ? (
        <Empty icon={BadgeCheck} title="No matching doctors" body="Adjust your filter or wait for new doctor registrations." />
      ) : (
        <div className="space-y-5">
          {filtered.map((d) => (
            <Card key={d.doctor_id}>
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-[#0C1B48]/10 pb-4">
                <div>
                  <p className="text-xl font-medium" style={{ fontFamily: SERIF }}>{nameOf(d)}</p>
                  <p className="text-sm text-[#0C1B48]/65">{d.specialty} &middot; NPI {d.npi_number} &middot; {d.email}</p>
                </div>
                <Chip tone={statusTone(d.kyc_status)}>{humanize(d.kyc_status)}</Chip>
              </div>
              {!(d.state_licenses || []).length ? (
                <p className="text-sm text-[#0C1B48]/55">No state license certificates uploaded yet.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[680px] border-collapse text-left text-sm">
                    <thead>
                      <tr className="border-b border-[#0C1B48]/12 text-[0.72rem] font-semibold uppercase tracking-wider text-[#0C1B48]/55">
                        <th className="py-2.5 pr-3">State</th>
                        <th className="py-2.5 pr-4">License Number</th>
                        <th className="py-2.5 pr-4">Expires</th>
                        <th className="py-2.5 pr-4">Status</th>
                        <th className="py-2.5 pr-4">Certificate</th>
                        <th className="py-2.5 text-right">Review Decision</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#0C1B48]/8">
                      {d.state_licenses.map((l) => (
                        <tr key={l.id}>
                          <td className="py-3 pr-3"><Chip tone="navy">{l.state_code}</Chip></td>
                          <td className="py-3 pr-4 font-semibold">{l.license_number}</td>
                          <td className="py-3 pr-4 text-xs">{String(l.expiration_date || '').slice(0, 10)}</td>
                          <td className="py-3 pr-4"><Chip tone={statusTone(l.verification_status)}>{humanize(l.verification_status)}</Chip></td>
                          <td className="py-3 pr-4">
                            <Btn size="sm" variant="ghost" onClick={() => viewCert(l.id)}><Eye className="h-3.5 w-3.5" /> View PDF</Btn>
                          </td>
                          <td className="py-3 text-right">
                            <div className="inline-block text-left">
                              <ReviewActions busy={busyMap[l.id]} onReview={(dec, note) => reviewLic(l.id, dec, note)} />
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

/* ----------------------------------------------------- 2. RBAC TAB */

const ALL_MODULES = {
  doctor: ['own_appointments_only', 'patient_chart_assigned', 'ai_soap_scribe', 'prescriptions_erx', 'state_licenses', 'retell_calls', 'raise_ticket'],
  patient: ['find_doctor', 'book_appointment', 'own_visits_and_records', 'retell_voice_call', 'profile_and_id', 'raise_ticket'],
  admin: ['doctor_kyc_licenses', 'role_access_control', 'support_tickets', 'retell_call_costs', 'audit_and_revenue_ledger'],
};

function RbacTab() {
  const [policies, setPolicies] = useState(null);
  const [saving, setSaving] = useState('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  const load = useCallback(() => {
    apiFetch('/admin/rbac')
      .then((d) => setPolicies(d.policies || []))
      .catch((e) => { setErr(errText(e)); setPolicies([]); });
  }, []);
  useEffect(() => { load(); }, [load]);

  const toggleModule = (roleName, mod) => {
    setPolicies((prev) =>
      prev.map((p) => {
        if (p.role_name !== roleName) return p;
        const has = p.allowed_modules.includes(mod);
        return { ...p, allowed_modules: has ? p.allowed_modules.filter((m) => m !== mod) : [...p.allowed_modules, mod] };
      })
    );
  };

  const savePolicy = async (p) => {
    setSaving(p.role_name); setErr(''); setMsg('');
    try {
      await apiFetch(`/admin/rbac/${p.role_name}`, {
        method: 'PUT',
        body: JSON.stringify({ allowed_modules: p.allowed_modules, scope_note: p.scope_note }),
      });
      setMsg(`Saved role access policy for ${humanize(p.role_name)}.`);
      load();
    } catch (e) { setErr(errText(e)); } finally { setSaving(''); }
  };

  if (policies == null) return <Spinner label="Loading role access policies" />;
  return (
    <div className="space-y-5">
      <Notice tone="ok">{msg}</Notice>
      <Notice tone="error">{err}</Notice>
      {policies.map((p) => (
        <Card key={p.role_name}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-xl font-medium" style={{ fontFamily: SERIF }}>{humanize(p.role_name)} Role</p>
              <p className="mt-1 text-sm text-[#0C1B48]/65">{p.scope_note}</p>
            </div>
            <Chip tone={p.patient_phi_access ? 'glacier' : 'navy'}>
              {p.patient_phi_access ? 'Scoped Clinical Access' : 'Workflow Only (No Patient PHI)'}
            </Chip>
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            {(ALL_MODULES[p.role_name] || p.allowed_modules).map((mod) => {
              const active = p.allowed_modules.includes(mod);
              return (
                <button
                  key={mod}
                  type="button"
                  onClick={() => toggleModule(p.role_name, mod)}
                  className="inline-flex items-center gap-1.5 rounded-full border px-4 py-2 text-xs font-semibold transition-colors"
                  style={{
                    backgroundColor: active ? C.navy : '#FFFFFF',
                    color: active ? C.frost : C.navy,
                    borderColor: active ? C.navy : 'rgba(12,27,72,0.18)',
                  }}
                >
                  {active ? <Check className="h-3.5 w-3.5 text-[#F2EA1E]" /> : null}
                  {humanize(mod)}
                </button>
              );
            })}
          </div>
          <div className="mt-4 flex justify-end">
            <Btn size="sm" variant="primary" loading={saving === p.role_name} onClick={() => savePolicy(p)}>Save {p.role_name} permissions</Btn>
          </div>
        </Card>
      ))}
    </div>
  );
}

/* ----------------------------------------------------- 3. TICKETS TAB */

function TicketsTab({ onBadgeChange }) {
  const [tickets, setTickets] = useState(null);
  const [statusFilter, setStatusFilter] = useState('all');
  const [roleFilter, setRoleFilter] = useState('all');
  const [monthFilter, setMonthFilter] = useState('');
  const [sort, setSort] = useState('latest');
  const [selected, setSelected] = useState(null);
  const [reply, setReply] = useState('Your issue is resolved.');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const load = useCallback(() => {
    const qs = new URLSearchParams({ sort });
    if (statusFilter !== 'all') qs.set('status_filter', statusFilter);
    if (roleFilter !== 'all') qs.set('role', roleFilter);
    if (monthFilter) qs.set('month', monthFilter);
    apiFetch(`/tickets?${qs.toString()}`)
      .then((d) => {
        const rows = d.tickets || [];
        setTickets(rows);
        if (onBadgeChange && statusFilter === 'all' && roleFilter === 'all' && !monthFilter) {
          onBadgeChange(rows.filter((x) => x.status === 'open').length);
        }
      })
      .catch((e) => { setErr(errText(e)); setTickets([]); });
  }, [statusFilter, roleFilter, monthFilter, sort, onBadgeChange]);

  useEffect(() => { load(); }, [load]);

  const openAttachment = async (t) => {
    try {
      const blob = await apiFetch(`/tickets/${t.id}/attachment`, { responseType: 'blob' });
      const url = URL.createObjectURL(blob);
      const w = window.open(url, '_blank', 'noopener,noreferrer');
      if (!w) saveBlob(blob, t.attachment_original_name || 'attachment');
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (e) { setErr(errText(e)); }
  };

  const resolveTicket = async (e) => {
    e.preventDefault();
    if (!selected || !reply.trim()) return;
    setBusy(true); setErr('');
    try {
      const updated = await apiFetch(`/tickets/${selected.id}/resolve`, {
        method: 'PUT',
        body: JSON.stringify({ admin_response: reply.trim() }),
      });
      setSelected(updated);
      load();
    } catch (e2) { setErr(errText(e2)); } finally { setBusy(false); }
  };

  return (
    <div className="space-y-5">
      <Notice tone="error">{err}</Notice>
      <Card>
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label="Status">
            <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="all">All tickets</option>
              <option value="open">Open</option>
              <option value="resolved">Resolved</option>
            </Select>
          </Field>
          <Field label="Raised by role">
            <Select value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)}>
              <option value="all">All roles</option>
              <option value="doctor">Doctor</option>
              <option value="patient">Patient</option>
            </Select>
          </Field>
          <Field label="Month">
            <Input type="month" value={monthFilter} onChange={(e) => setMonthFilter(e.target.value)} />
          </Field>
          <Field label="Sort by date">
            <Select value={sort} onChange={(e) => setSort(e.target.value)}>
              <option value="latest">Latest first</option>
              <option value="oldest">Oldest first</option>
            </Select>
          </Field>
        </div>
      </Card>

      <Card>
        <SectionHead title="Raised support tickets" sub="Click any ticket to inspect the error screenshot/PDF and mark it resolved." />
        {tickets == null ? (
          <Spinner label="Loading support tickets" />
        ) : tickets.length === 0 ? (
          <Empty icon={LifeBuoy} title="No tickets found" body="Issues submitted by doctors or users appear here." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[780px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-[#0C1B48]/12 text-[0.72rem] font-semibold uppercase tracking-wider text-[#0C1B48]/55">
                  <th className="py-3 pr-3">Ticket #</th>
                  <th className="py-3 pr-4">Date</th>
                  <th className="py-3 pr-4">Raised By</th>
                  <th className="py-3 pr-4">Issue</th>
                  <th className="py-3 pr-4">Attachment</th>
                  <th className="py-3 pr-4">Status</th>
                  <th className="py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#0C1B48]/8">
                {tickets.map((t) => (
                  <tr key={t.id} className="hover:bg-[#EEF4FC]/70">
                    <td className="py-3.5 pr-3 font-semibold">{t.ticket_number}</td>
                    <td className="py-3.5 pr-4 text-xs">{fmtWhen(t.created_at)}</td>
                    <td className="py-3.5 pr-4">
                      <p className="font-semibold">{t.raised_by_name}</p>
                      <p className="text-xs text-[#0C1B48]/55">{humanize(t.raised_by_role)}</p>
                    </td>
                    <td className="py-3.5 pr-4">
                      <p className="font-medium">{t.subject}</p>
                      <p className="text-xs text-[#0C1B48]/55">{t.category}</p>
                    </td>
                    <td className="py-3.5 pr-4 text-xs">
                      {t.has_attachment ? <Btn size="sm" variant="ghost" onClick={() => openAttachment(t)}><Eye className="h-3.5 w-3.5" /> View</Btn> : 'None'}
                    </td>
                    <td className="py-3.5 pr-4"><Chip tone={statusTone(t.status)}>{humanize(t.status)}</Chip></td>
                    <td className="py-3.5 text-right">
                      <Btn size="sm" variant="primary" onClick={() => { setSelected(t); setReply(t.admin_response || 'Your issue is resolved.'); }}>
                        {t.status === 'resolved' ? 'View' : 'Resolve'}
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
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            className="fixed inset-0 z-[100] flex items-center justify-center bg-[#060D2A]/75 p-4"
            onClick={(e) => { if (e.target === e.currentTarget) setSelected(null); }}
          >
            <div className="w-full max-w-xl overflow-hidden rounded-[2rem] border border-[#0C1B48]/15 bg-[#EEF4FC] text-[#0C1B48] shadow-2xl">
              <div className="flex items-start justify-between border-b border-[#0C1B48]/10 bg-white px-6 py-5">
                <div>
                  <h2 className="text-2xl font-light" style={{ fontFamily: SERIF }}>{selected.ticket_number}: {selected.subject}</h2>
                  <p className="mt-1 text-xs text-[#0C1B48]/60">{selected.raised_by_name} ({selected.raised_by_role}) &middot; {fmtWhen(selected.created_at)}</p>
                </div>
                <button type="button" onClick={() => setSelected(null)} className="grid h-9 w-9 place-items-center rounded-full border border-[#0C1B48]/15 bg-[#EEF4FC]"><X className="h-4 w-4" /></button>
              </div>
              <div className="space-y-4 p-6">
                <Card>
                  <p className="text-xs font-semibold uppercase tracking-wider text-[#0C1B48]/50">Reported issue</p>
                  <p className="mt-2 text-sm leading-relaxed">{selected.description}</p>
                  {selected.has_attachment ? (
                    <div className="mt-3">
                      <Btn size="sm" variant="ghost" onClick={() => openAttachment(selected)}><Download className="h-3.5 w-3.5" /> Open attachment ({selected.attachment_original_name})</Btn>
                    </div>
                  ) : null}
                </Card>

                <form onSubmit={resolveTicket} className="space-y-3">
                  <Field label="Resolution message to user">
                    <Textarea value={reply} onChange={(e) => setReply(e.target.value)} required className="min-h-[5rem]" />
                  </Field>
                  <div className="flex justify-end gap-2">
                    <Btn variant="ghost" onClick={() => setSelected(null)}>Close</Btn>
                    <Btn type="submit" variant="primary" loading={busy}>
                      <Send className="h-4 w-4" /> Send and resolve
                    </Btn>
                  </div>
                </form>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/* ----------------------------------------------------- 4. RETELL CALL COSTS */

function RetellCostsTab() {
  const [data, setData] = useState(null);
  const [month, setMonth] = useState('');
  const [sort, setSort] = useState('latest');
  const [syncing, setSyncing] = useState(false);
  const [err, setErr] = useState('');

  const load = useCallback((sync = false) => {
    if (sync) setSyncing(true);
    const qs = new URLSearchParams({ sort });
    if (month) qs.set('month', month);
    if (sync) qs.set('sync', 'true');
    apiFetch(`/retell/admin/analytics?${qs.toString()}`)
      .then(setData)
      .catch((e) => { setErr(errText(e)); setData({ calls: [] }); })
      .finally(() => setSyncing(false));
  }, [month, sort]);

  useEffect(() => { load(false); }, [load]);

  if (data == null) return <Spinner label="Loading Retell AI call costs" />;
  const kpis = [
    ['Cost per call (avg)', usd(data.avg_cost_per_call_usd), C.navy, C.frost],
    ['Weekly spend', usd(data.weekly_spend_usd), C.glacier, C.navy],
    ['Monthly spend', usd(data.monthly_spend_usd), C.lemon, C.navy],
    ['Total spend', usd(data.total_spend_usd), C.azure, C.frost],
  ];

  return (
    <div className="space-y-6">
      <Notice tone="error">{err}</Notice>
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {kpis.map(([label, val, bg, fg]) => (
          <div key={label} className="rounded-3xl p-5" style={{ backgroundColor: bg, color: fg }}>
            <p className="text-[1.9rem] font-light leading-none sm:text-[2.3rem] tabular-nums" style={{ fontFamily: SERIF }}>{val}</p>
            <p className="mt-2 text-xs font-semibold sm:text-sm">{label}</p>
          </div>
        ))}
      </div>

      <Card>
        <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
          <div className="grid flex-1 gap-3 sm:grid-cols-3">
            <Field label="Filter by month">
              <Input type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
            </Field>
            <Field label="Sort calls">
              <Select value={sort} onChange={(e) => setSort(e.target.value)}>
                <option value="latest">Latest first</option>
                <option value="oldest">Oldest first</option>
              </Select>
            </Field>
            <div className="flex items-end">
              <Btn variant="ghost" size="sm" loading={syncing} onClick={() => load(true)}>
                <RefreshCw className="h-4 w-4" /> Sync Retell API
              </Btn>
            </div>
          </div>
        </div>

        <SectionHead
          title={`Call spend history (${data.calls?.length || 0} calls)`}
          sub={data.retell_live_configured ? 'Connected to live Retell AI billing data.' : 'Tracking local & webhook call spend (connect RETELL_API_KEY in backend/.env to sync live billing).'}
        />

        {!(data.calls || []).length ? (
          <Empty icon={PhoneCall} title="No Retell AI calls for this period" body="Call costs appear automatically as voice calls complete." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-[#0C1B48]/12 text-[0.72rem] font-semibold uppercase tracking-wider text-[#0C1B48]/55">
                  <th className="py-3 pr-3">S.No</th>
                  <th className="py-3 pr-4">Date and Time</th>
                  <th className="py-3 pr-4">Retell Call ID</th>
                  <th className="py-3 pr-4">Type</th>
                  <th className="py-3 pr-4">State</th>
                  <th className="py-3 pr-4">Duration</th>
                  <th className="py-3 pr-4">Status</th>
                  <th className="py-3 text-right">Amount Spent</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#0C1B48]/8">
                {data.calls.map((c, idx) => (
                  <tr key={c.id} className="hover:bg-[#EEF4FC]/70">
                    <td className="py-3 pr-3 font-semibold text-[#0C1B48]/55">{idx + 1}</td>
                    <td className="py-3 pr-4 text-xs">{fmtWhen(c.created_at)}</td>
                    <td className="py-3 pr-4 text-xs font-medium">{c.retell_call_id}</td>
                    <td className="py-3 pr-4 text-xs">{humanize(c.call_type)}</td>
                    <td className="py-3 pr-4"><Chip tone="navy">{c.patient_state}</Chip></td>
                    <td className="py-3 pr-4 text-xs tabular-nums">{c.duration_seconds}s</td>
                    <td className="py-3 pr-4"><Chip tone={statusTone(c.status)}>{humanize(c.status)}</Chip></td>
                    <td className="py-3 text-right font-semibold tabular-nums">{usd(c.cost_usd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

/* ----------------------------------------------------- 5. AUDIT + REVENUE */

function AuditAndRevenueTab() {
  const [subTab, setSubTab] = useState('audit');
  const [logs, setLogs] = useState(null);
  const [rev, setRev] = useState(null);
  const [role, setRole] = useState('all');
  const [actionScope, setActionScope] = useState('all');
  const [month, setMonth] = useState('');
  const [dateStr, setDateStr] = useState('');
  const [sort, setSort] = useState('latest');
  const [verifying, setVerifying] = useState(false);
  const [chainRes, setChainRes] = useState(null);
  const [err, setErr] = useState('');

  const loadAudit = useCallback(() => {
    const qs = new URLSearchParams({ limit: '150', sort, action_scope: actionScope });
    if (role !== 'all') qs.set('role', role);
    if (month) qs.set('month', month);
    if (dateStr) qs.set('date_str', dateStr);
    apiFetch(`/admin/audit-logs?${qs.toString()}`)
      .then((d) => setLogs(d.logs || []))
      .catch((e) => { setErr(errText(e)); setLogs([]); });
  }, [role, actionScope, month, dateStr, sort]);

  const loadRev = useCallback(() => {
    const qs = new URLSearchParams({ sort });
    if (month) qs.set('month', month);
    apiFetch(`/admin/revenue/summary?${qs.toString()}`)
      .then(setRev)
      .catch((e) => { setErr(errText(e)); setRev({}); });
  }, [month, sort]);

  useEffect(() => { loadAudit(); }, [loadAudit]);
  useEffect(() => { loadRev(); }, [loadRev]);

  const verifyChain = async () => {
    setVerifying(true); setErr('');
    try { setChainRes(await apiFetch('/admin/audit-logs/verify')); } catch (e) { setErr(errText(e)); } finally { setVerifying(false); }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Seg
          id="admin-audit-sub"
          value={subTab}
          onChange={setSubTab}
          options={[
            { value: 'audit', label: 'Audit and login logs' },
            { value: 'revenue', label: 'Revenue and commissions' },
          ]}
        />
        {(month || dateStr || role !== 'all' || actionScope !== 'all') && (
          <Btn size="sm" variant="ghost" onClick={() => { setRole('all'); setActionScope('all'); setMonth(''); setDateStr(''); setSort('latest'); }}>
            Clear filters
          </Btn>
        )}
      </div>

      <Notice tone="error">{err}</Notice>

      {subTab === 'audit' && (
        <div className="space-y-5">
          <div className="rounded-[1.75rem] p-6 text-[#EEF4FC]" style={{ backgroundColor: C.navy }}>
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <p className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.14em]" style={{ color: C.glacier }}><ShieldCheck className="h-4 w-4" /> Tamper-evident SHA-256 ledger</p>
                <p className="mt-1.5 text-sm text-[#EEF4FC]/75">Verify the full audit hash chain or filter login events by role, month, and date.</p>
              </div>
              <Btn variant="lemon" loading={verifying} onClick={verifyChain}><ShieldCheck className="h-4 w-4" /> Verify integrity</Btn>
            </div>
            {chainRes && (
              <div className="mt-4 rounded-2xl bg-[#EEF4FC]/10 p-4 text-sm">
                <p className="font-semibold text-[#F2EA1E]">{chainRes.valid ? 'Chain intact — no tampering detected.' : 'Integrity issue detected.'}</p>
                <div className="mt-2 text-xs text-[#EEF4FC]/85"><Pretty value={chainRes} /></div>
              </div>
            )}
          </div>

          <Card>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <Field label="Sort">
                <Select value={sort} onChange={(e) => setSort(e.target.value)}>
                  <option value="latest">Latest first</option>
                  <option value="oldest">Oldest first</option>
                </Select>
              </Field>
              <Field label="Role">
                <Select value={role} onChange={(e) => setRole(e.target.value)}>
                  <option value="all">All roles</option>
                  <option value="doctor">Doctor</option>
                  <option value="patient">Patient</option>
                  <option value="admin">Admin</option>
                  <option value="system">System</option>
                </Select>
              </Field>
              <Field label="Event type">
                <Select value={actionScope} onChange={(e) => setActionScope(e.target.value)}>
                  <option value="all">All events</option>
                  <option value="logins">Logins and logouts only</option>
                </Select>
              </Field>
              <Field label="Filter by month">
                <Input type="month" value={month} onChange={(e) => { setMonth(e.target.value); setDateStr(''); }} />
              </Field>
              <Field label="Exact date">
                <Input type="date" value={dateStr} onChange={(e) => { setDateStr(e.target.value); setMonth(''); }} />
              </Field>
            </div>
          </Card>

          <Card>
            <SectionHead title={`Audit entries (${logs ? logs.length : 0})`} sub="Filtered system actions and user login records." />
            {logs == null ? <Spinner label="Loading audit logs" /> : logs.length === 0 ? (
              <Empty icon={FileSearch} title="No audit logs matched your filter" body="Try clearing the date, month, or role filter." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[780px] border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-[#0C1B48]/12 text-[0.72rem] font-semibold uppercase tracking-wider text-[#0C1B48]/55">
                      <th className="py-3 pr-3">#</th>
                      <th className="py-3 pr-4">Date and Time</th>
                      <th className="py-3 pr-4">User</th>
                      <th className="py-3 pr-4">Role</th>
                      <th className="py-3 pr-4">Action</th>
                      <th className="py-3 pr-4">IP Address</th>
                      <th className="py-3 text-right">SHA-256 Hash</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#0C1B48]/8">
                    {logs.map((r) => (
                      <tr key={r.sequence_num} className="hover:bg-[#EEF4FC]/70">
                        <td className="py-3 pr-3 text-xs font-semibold text-[#0C1B48]/55">{r.sequence_num}</td>
                        <td className="py-3 pr-4 text-xs">{fmtWhen(r.timestamp_iso)}</td>
                        <td className="py-3 pr-4 font-medium">{r.actor_name}</td>
                        <td className="py-3 pr-4"><Chip tone="soft">{humanize(r.actor_role)}</Chip></td>
                        <td className="py-3 pr-4 text-xs font-semibold">{humanize(r.action)}</td>
                        <td className="py-3 pr-4 text-xs text-[#0C1B48]/65">{r.ip_address}</td>
                        <td className="py-3 text-right text-xs text-[#0C1B48]/55">{r.record_hash}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      )}

      {subTab === 'revenue' && (
        <div className="space-y-5">
          {rev == null ? <Spinner label="Loading revenue audit" /> : (
            <>
              <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                {[
                  ['Gross volume', usd(rev.gross_volume_usd), C.navy, C.frost],
                  ['Platform commission', usd(rev.platform_commission_usd), C.lemon, C.navy],
                  ['Doctor payouts', usd(rev.doctor_payouts_usd), C.glacier, C.navy],
                  ['Total appointments', String(rev.total_appointments ?? 0), C.azure, C.frost],
                ].map(([label, val, bg, fg]) => (
                  <div key={label} className="rounded-3xl p-5" style={{ backgroundColor: bg, color: fg }}>
                    <p className="text-[1.9rem] font-light leading-none tabular-nums" style={{ fontFamily: SERIF }}>{val}</p>
                    <p className="mt-2 text-xs font-semibold sm:text-sm">{label}</p>
                  </div>
                ))}
              </div>

              <Card>
                <div className="mb-4 grid gap-3 sm:grid-cols-2">
                  <Field label="Filter transactions by month">
                    <Input type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
                  </Field>
                  <Field label="Sort transactions">
                    <Select value={sort} onChange={(e) => setSort(e.target.value)}>
                      <option value="latest">Latest first</option>
                      <option value="oldest">Oldest first</option>
                    </Select>
                  </Field>
                </div>

                <SectionHead title="Revenue and commission transactions" sub="Shown inside Audit only." />
                {!(rev.recent_transactions || []).length ? (
                  <Empty icon={DollarSign} title="No transactions for this period" body="Paid platform transactions appear here." />
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[660px] border-collapse text-left text-sm">
                      <thead>
                        <tr className="border-b border-[#0C1B48]/12 text-[0.72rem] font-semibold uppercase tracking-wider text-[#0C1B48]/55">
                          <th className="py-3 pr-4">Date</th>
                          <th className="py-3 pr-4">Method</th>
                          <th className="py-3 pr-4">Gross</th>
                          <th className="py-3 pr-4">Commission</th>
                          <th className="py-3 pr-4">Doctor Payout</th>
                          <th className="py-3 text-right">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#0C1B48]/8">
                        {rev.recent_transactions.map((t) => (
                          <tr key={t.id}>
                            <td className="py-3 pr-4 text-xs">{fmtWhen(t.created_at)}</td>
                            <td className="py-3 pr-4 text-xs">{humanize(t.payment_method)}</td>
                            <td className="py-3 pr-4 font-semibold">{usd(t.gross_amount_usd)}</td>
                            <td className="py-3 pr-4 font-semibold text-[#1E4FA8]">{usd(t.platform_commission_usd)}</td>
                            <td className="py-3 pr-4">{usd(t.doctor_payout_usd)}</td>
                            <td className="py-3 text-right"><Chip tone={statusTone(t.status)}>{humanize(t.status)}</Chip></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/* ----------------------------------------------------------------- PAGE */

export default function AdminConsole() {
  const [tab, setTab] = useState('kyc');
  const [openTickets, setOpenTickets] = useState(0);
  const t = TABS.find((x) => x.id === tab) || TABS[0];

  useEffect(() => { document.title = 'System admin | US Telemedicine'; }, []);
  useEffect(() => {
    apiFetch('/tickets?status_filter=open').then((d) => setOpenTickets((d.tickets || []).length)).catch(() => {});
  }, []);

  const tabs = useMemo(
    () => TABS.map((x) => (x.id === 'tickets' && openTickets > 0 ? { ...x, badge: openTickets } : x)),
    [openTickets]
  );

  return (
    <PortalShell role="admin" tabs={tabs} active={tab} onChange={setTab} title={t.heading} subtitle={t.subtitle}>
      {tab === 'kyc' && <KycTab />}
      {tab === 'rbac' && <RbacTab />}
      {tab === 'tickets' && <TicketsTab onBadgeChange={setOpenTickets} />}
      {tab === 'retell' && <RetellCostsTab />}
      {tab === 'audit' && <AuditAndRevenueTab />}
    </PortalShell>
  );
}
