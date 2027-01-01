import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { ArrowUpRight, Receipt, CalendarDays, Scissors, ChevronRight, Clock } from "lucide-react";
import { apiFetch, fmtDateTime } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { initialPeriod, MoneyStat } from "../finance/FinancePage";
import { QueryError } from "../../components/PageState";

export interface OverviewActivity {
  billedTodayPaise: number;
  tasks: {
    id: string;
    customer: string;
    reference: string;
    kind: string;
    detail: string;
    due_at: string;
    href: string;
    today: boolean;
    overdue: boolean;
  }[];
}

const shortcuts = [
  { to: "/billing", icon: Receipt, name: "Sell a dress", detail: "Create a bill & collect payment" },
  { to: "/rentals?new=1", icon: CalendarDays, name: "Rent a dress", detail: "Check dates & reserve an outfit" },
  { to: "/custom-orders?new=1", icon: Scissors, name: "Create custom order", detail: "Design, measurements & delivery" },
];

export function DashboardActivity({ snapshot }: { snapshot?: OverviewActivity }) {
  const { staff } = useAuth();
  const [view, setView] = useState("today");
  const period = initialPeriod();
  const activity = useQuery({
    queryKey: ["dashboard-activity"],
    queryFn: () => apiFetch<OverviewActivity>("/api/finance/activity"),
    enabled: !snapshot,
    refetchInterval: 30000,
  });
  const finance = useQuery({
    queryKey: ["finance", period.from, period.to],
    queryFn: () => apiFetch<{ summary: { billed_paise: number; tax_paise: number; collections_paise: number } }>(
      `/api/finance/overview?from=${period.from}&to=${period.to}`,
    ),
    enabled: !snapshot && staff?.role === "owner",
    refetchInterval: 30000,
  });
  const data = snapshot ?? activity.data;
  const summary = finance.data?.summary;
  const shown = (data?.tasks ?? []).filter(task =>
    view === "today" ? task.today || task.overdue : view === "overdue" ? task.overdue : !task.overdue,
  );
  return (
    <div className="space-y-6">
      <div className="service-actions dashboard-shortcuts">
        {shortcuts.map(({ to, icon: Icon, name, detail }) => (
          <Link to={to} key={to}>
            <span className="service-icon"><Icon size={22}/></span>
            <div><strong>{name}</strong><small>{detail}</small></div>
            <ArrowUpRight size={18}/>
          </Link>
        ))}
      </div>
      <section className="panel">
        <div className="section-heading">
          <div><h2>Today’s work</h2></div>
          <Link to={snapshot ? "/rentals" : "/notifications"} className="text-action">
            {snapshot ? "All bookings" : "All reminders"} <ChevronRight size={15}/>
          </Link>
        </div>
        <div className="task-tabs segmented">
          {[["today", "Today & overdue"], ["overdue", "Overdue only"], ["week", "Next 7 days"]].map(([value, label]) => (
            <button key={value} aria-pressed={view === value} className={view === value ? "selected" : ""} onClick={() => setView(value!)}>{label}</button>
          ))}
        </div>
        {!snapshot && activity.error ? <QueryError error={activity.error} retry={() => void activity.refetch()}/> :
          !data ? <p role="status" className="empty-copy">Loading upcoming work…</p> :
          shown.length === 0 ? (
            <div className="task-empty">
              <CalendarDays size={30}/>
              <h3>{view === "overdue" ? "No overdue tasks" : "You’re up to date for this view"}</h3>
              <p>{snapshot ? "Scheduled pickups and returns appear here automatically." : "New bookings and delivery dates will appear here automatically."}</p>
              <Link className="text-action" to="/rentals">View bookings</Link>
            </div>
          ) : (
            <>
              <div className="table-scroll">
                <table className="data-table task-table mobile-records">
                  <thead><tr><th>Customer / reference</th><th>Task</th><th>Dress / order</th><th>When</th><th/></tr></thead>
                  <tbody>{shown.slice(0, 8).map(task => (
                    <tr key={task.id + task.kind}>
                      <td><strong>{task.customer}</strong><small className="block text-stone-500 mt-1">{task.reference}</small></td>
                      <td data-label="Task"><span className={`task-kind ${task.overdue ? "late" : ""}`}>{task.kind}</span></td>
                      <td data-label="Dress / order">{task.detail}</td>
                      <td data-label="When"><span className={task.overdue ? "text-rose-700 font-medium" : ""}>{task.overdue ? "Overdue · " : ""}{fmtDateTime(task.due_at)}</span></td>
                      <td className="record-action"><Link className="text-action" to={task.href} aria-label={`Open ${task.kind.toLowerCase()} ${task.reference}`}>Open {task.kind.toLowerCase()} <ChevronRight size={14}/></Link></td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
              {shown.length > 8 && <p className="help-copy">Showing the first 8 tasks. Open {snapshot ? "bookings" : "reminders"} to review the full queue.</p>}
            </>
          )}
      </section>
      <div className="dashboard-money">
        {data && <MoneyStat label="Billed today" value={data.billedTodayPaise} hint="Net charges posted today, including tax" icon={Receipt} accent/>}
        {!snapshot && staff?.role === "owner" && summary ? <>
          <MoneyStat label="This month’s net billing" value={summary.billed_paise - summary.tax_paise} hint="After credits; before tax"/>
          <MoneyStat label="This month’s collections" value={summary.collections_paise} hint="Receipts less refunds; excludes deposits"/>
        </> : (
          <article className="panel today-note">
            <Clock size={22}/><h2>Your next handover matters</h2><p>Review due tasks, check the outfit and save the payment receipt before pickup or delivery.</p>
          </article>
        )}
      </div>
      {!snapshot && finance.error && <QueryError error={finance.error} retry={() => void finance.refetch()}/>}
    </div>
  );
}
