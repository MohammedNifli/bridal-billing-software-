import {PrinterSetup} from "../../components/DocumentPreview";
import {useAuth} from "../../lib/auth";
import {ApiDiagnostics} from "./ApiDiagnostics";
import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "../../lib/api";
import { BusinessEditor,ReminderRules } from "./BusinessEditor";
import { Field, Notice } from "../../components/WorkflowUI";
import { AuditHistory } from "./AuditHistory";

export function SettingsPage() {
  const {staff:viewer} = useAuth();
  const [section,setSection] = useState("Business");
  const qc = useQueryClient();
  const [msg, setMsg] = useState<string | null>(null);
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [issued, setIssued] = useState<{ email: string; password: string } | null>(null);
  const [businessSaved, setBusinessSaved] = useState(false);
  const [role, setRole] = useState<"owner" | "counter" | "tailor">("counter");

  const settings = useQuery({ enabled:viewer?.role==="owner", queryKey: ["settings"], queryFn: () => apiFetch<{ settings: any; hostedSettings?: boolean }>("/api/settings") });
  const hosted = settings.data?.hostedSettings === true;
  const staff = useQuery({ enabled:section==="Staff" && viewer?.role==="owner", queryKey: ["staff"], queryFn: () => apiFetch<{ staff: any[] }>("/api/settings/staff") });

  const addStaff = useMutation({
    mutationFn: () =>
      apiFetch<{ generatedPassword?: string; staff: { email: string } }>("/api/settings/staff", {
        method: "POST",
        body: JSON.stringify({ fullName, email, role, ...(hosted ? {} : { password }) }),
      }),
    onSuccess: (result) => {
      setFullName(""); setEmail(""); setPassword(""); setMsg("Staff member created.");
      setIssued(result.generatedPassword ? { email: result.staff.email, password: result.generatedPassword } : null);
      void qc.invalidateQueries({ queryKey: ["staff"] });
    },
  });

  const s = settings.data?.settings;

  if(viewer?.role!=="owner") return <section className="panel"><h1>Settings require owner access</h1></section>;
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold text-stone-900">Boutique Settings & Staff</h1>
      <nav aria-label="Settings sections" className="flex flex-wrap gap-2">
        {["Business","Reminders","Staff","Change history","Receipt printer","API health"].map(name=>
          <button key={name} type="button" aria-pressed={name===section} className={name===section?"btn":"btn-secondary"} onClick={()=>setSection(name)}>{name}</button>)}
      </nav>
      <Notice error={settings.error}/>
      <div hidden={section!=="Business"}>{settings.isPending && <p role="status">Loading business settings…</p>}
        <Notice message={businessSaved ? "Settings saved. New transactions use this configuration." : null}/>
        {s&&<BusinessEditor key={s.version} settings={s} hosted={hosted} onSaved={() => setBusinessSaved(true)} onChanged={() => setBusinessSaved(false)}/>}
        {s&&<p className="help-copy">{s.timezone} · {s.currency} · {s.sample_mode?"Sample documents":"Live documents"}</p>}</div>
      {section==="Reminders"&&<ReminderRules hosted={hosted}/>}
      {section==="Change history"&&<AuditHistory/>}
      {section==="Receipt printer"&&(hosted ? <section className="panel"><h2>Receipt printer</h2><p>Use the browser print or PDF option on a receipt. Direct printing requires a connection to a printer on the shop network.</p></section> : <PrinterSetup/>)}
      {section==="API health"&&viewer?.role==="owner"&&<ApiDiagnostics/>}
      <div hidden={section!=="Staff"} className="space-y-4">
      <Notice message={msg} error={staff.error??addStaff.error}/>
      {issued&&<section className="panel space-y-3"><h2>Staff sign-in ready</h2>
        <p>Give this password privately to {issued.email}. It is shown here once.</p>
        <input aria-label="Generated staff password" readOnly value={issued.password} onFocus={event=>event.target.select()}/>
        <button type="button" className="btn-secondary" onClick={()=>setIssued(null)}>Hide password</button>
      </section>}
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); addStaff.mutate(); }} className="bg-white rounded-xl border border-stone-200 p-5 grid md:grid-cols-5 gap-3">
        <Field label="Staff name"><input required value={fullName} onChange={(e) => setFullName(e.target.value)} className="border border-stone-300 rounded-lg px-3 py-2 text-sm" /></Field>
        <Field label="Sign-in email"><input required type="email" value={email} onChange={(e) => setEmail(e.target.value)} className="border border-stone-300 rounded-lg px-3 py-2 text-sm" /></Field>
        {hosted?<p className="help-copy self-center">A strong password is generated when you add this staff member.</p>:<Field label="Password (8 or more characters)"><input required type="password" minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} className="border border-stone-300 rounded-lg px-3 py-2 text-sm" /></Field>}
        <Field label="Staff role"><select value={role} onChange={(e) => setRole(e.target.value as any)} className="border border-stone-300 rounded-lg px-3 py-2 text-sm">
          <option value="counter">Counter</option>
          <option value="tailor">Tailor</option>
          <option value="owner">Owner</option>
        </select></Field>
        <button disabled={addStaff.isPending || !s} type="submit" className="bg-rose-600 hover:bg-rose-700 text-white text-sm font-medium rounded-lg px-4 py-2">
          {addStaff.isPending?"Saving…":"Add staff"}
        </button>
      </form>

      <section className="bg-white rounded-xl border border-stone-200 overflow-x-auto">
        <div className="px-5 py-3 border-b border-stone-100 font-semibold text-sm">Staff Accounts</div>
        {staff.isLoading && <p className="p-4" role="status">Loading staff accounts…</p>}
        <table className="w-full text-sm">
          <thead className="bg-stone-50 text-xs uppercase text-stone-500">
            <tr>
              <th className="text-left px-4 py-2.5">Name</th>
              <th className="text-left px-4 py-2.5">Email</th>
              <th className="text-left px-4 py-2.5">Role</th>
              <th className="text-left px-4 py-2.5">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100">
            {staff.data?.staff.map((u) => (
              <tr key={u.id}>
                <td className="px-4 py-2.5 font-medium">{u.full_name}</td>
                <td className="px-4 py-2.5">{u.email}</td>
                <td className="px-4 py-2.5 uppercase text-xs font-semibold text-rose-700">{u.role}</td>
                <td className="px-4 py-2.5">{u.is_active ? "Active" : "Inactive"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      </div>
    </div>
  );
}
