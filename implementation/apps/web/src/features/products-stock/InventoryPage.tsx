import {useState} from "react";
import {useQuery} from "@tanstack/react-query";
import {Link} from "react-router-dom";
import {apiFetch,fmtINR,fmtDateTime} from "../../lib/api";
import {useAuth} from "../../lib/auth";
import {PageLoading,QueryError} from "../../components/PageState";
import {PeriodDressReport} from "../reports/PeriodDressReport";

type Dress={id:string;pieceCode:string;productName:string;timesRented:number;rentalFeeBilledPaise:number;performedFeeCollectedPaise:number;customerTotalDuePaise:number;amountStillToRecoverPaise?:number|null};
type Movement={id:string;sku?:string;material_code?:string;occurred_at:string;movement_type:string;signed_qty:string;unit:string;reason:string;actor_name:string;source_key:string};
const matches=(q:string,...values:unknown[])=>values.join(" ").toLowerCase().includes(q.trim().toLowerCase());

export function InventoryPage({performance=false}:{performance?:boolean}){
 const owner=useAuth().staff?.role==="owner";
 const [period,setPeriod]=useState(false);
 const [term,setTerm]=useState("");
 const [sort,setSort]=useState("most");
 const [page,setPage]=useState(1);
 const dresses=useQuery({queryKey:["report-dresses"],enabled:performance&&!period,queryFn:()=>apiFetch<{dresses:Dress[]}>("/api/reports/dresses")});
 const stock=useQuery({queryKey:["stock-ledger"],enabled:!performance,queryFn:()=>apiFetch<{movements:Movement[]}>("/api/inventory/movements")});
 const query=performance?dresses:stock;
 const results=performance
  ? (dresses.data?.dresses??[]).filter(d=>matches(term,d.pieceCode,d.productName)).sort((a,b)=>sort==="due"?b.customerTotalDuePaise-a.customerTotalDuePaise:sort==="least"?a.timesRented-b.timesRented:b.timesRented-a.timesRented)
  : (stock.data?.movements??[]).filter(m=>matches(term,m.sku,m.material_code,m.actor_name,m.source_key,m.reason,m.movement_type.replaceAll("_"," "))&&(sort==="in"?Number(m.signed_qty)>0:sort==="out"?Number(m.signed_qty)<0:true));
 const pages=Math.max(1,Math.ceil(results.length/12)),current=Math.min(page,pages),start=(current-1)*12;
 const headers=performance?["Dress","Rentals","Fee billed","Collected on rentals","Customer due",...(owner?["Cost left to recover"]:[])]:["Item","Date & time","Source","Movement","Quantity","Reason","Staff"];
 return <div className="space-y-5">
   <div className="page-heading"><div><span className="section-tag">Inventory</span>
    <h1>{performance?"Dress performance":"Stock movements"}</h1>
    <p>{performance?"Compare rental use and balances. Select a dress to see its full log.":"Review the latest 200 stock entries, newest first."}</p></div>
    {performance&&!period?<a className="btn-secondary" href="/api/reports/dresses-export.csv">Export all dresses · CSV</a>:<Link className="btn-secondary" to="/products">Products & stock</Link>}
   </div>
   {performance&&<div className="workspace-tabs">{["Lifetime","By period"].map((label,i)=><button key={label} aria-pressed={period===!!i} className={period===!!i?"active":""} onClick={()=>setPeriod(!!i)}>{label}</button>)}</div>}
   {period?<PeriodDressReport/>:<>
   <div className="list-toolbar collection-toolbar">
    <label className="list-search"><input type="search" aria-label={performance?"Search dresses":"Search movements"} placeholder={performance?"Dress name or code":"Item, reference or staff"} value={term} onChange={e=>{setTerm(e.target.value);setPage(1)}}/></label>
    <select className="category-filter" aria-label={performance?"Rank dresses":"Movement direction"} value={sort} onChange={e=>{setSort(e.target.value);setPage(1)}}>
     {performance?<><option value="most">Most rented</option><option value="least">Least rented</option><option value="due">Highest balance due</option></>:<><option value="most">All movements</option><option value="in">Stock in</option><option value="out">Stock out</option></>}
    </select>
   </div>
   {query.isPending?<PageLoading/>:query.error?<QueryError error={query.error} retry={()=>void query.refetch()}/>:!results.length?<p className="panel" role="status">{term||(!performance&&sort!=="most")?"No matches. Try another search or filter.":performance?"No rental dresses yet.":"No stock movements yet."}</p>:<>
   <div className="style-list overflow-x-auto"><table className={"data-table mobile-records inventory-grid"+(performance?" performance":"")}>
    <thead><tr>{headers.map(h=><th key={h} scope="col">{h}</th>)}</tr></thead>
    <tbody>{results.slice(start,start+12).map(d=>{
      const cells="pieceCode" in d
       ?[<Link className="text-action" to={"/dresses/"+d.id} state={{fromPerformance:true}}>{d.pieceCode} {d.productName}</Link>,d.timesRented,fmtINR(d.rentalFeeBilledPaise),fmtINR(d.performedFeeCollectedPaise),fmtINR(d.customerTotalDuePaise),...(owner?[d.amountStillToRecoverPaise==null?"Unknown":fmtINR(d.amountStillToRecoverPaise)]:[])]
       :[d.sku??d.material_code,fmtDateTime(d.occurred_at),d.source_key,d.movement_type.replaceAll("_"," "),(Number(d.signed_qty)>0?"+":"")+d.signed_qty+" "+(d.unit??""),d.reason,d.actor_name];
      return <tr key={d.id}>{cells.map((value,i)=><td key={headers[i]} data-label={headers[i]}>{value??"—"}</td>)}</tr>
    })}</tbody>
   </table></div>
   <nav className="flex items-center flex-wrap gap-3 justify-between" aria-label="Inventory pages">
    <span aria-live="polite">{start+1}–{Math.min(start+12,results.length)} of {results.length}</span>
    {pages>1&&<div className="flex gap-2"><button className="btn-secondary" disabled={current===1} onClick={()=>setPage(current-1)}>Previous</button><button className="btn-secondary" disabled={current===pages} onClick={()=>setPage(current+1)}>Next</button></div>}
   </nav></>}
   </>}
 </div>
}
