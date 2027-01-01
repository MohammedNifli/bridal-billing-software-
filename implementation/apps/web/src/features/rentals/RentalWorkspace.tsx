import {useCategoryFilter} from "../products-stock/Categories";
import {CustomerRecord} from "../customers/CustomerRecord";
import {ReservationForm} from "./ReservationForm";
import { useEffect,useState } from "react";

import { useMutation,useQuery,useQueryClient } from "@tanstack/react-query";

import { Link,useSearchParams } from "react-router-dom";

import { apiFetch,fmtDateTime,fmtINR } from "../../lib/api";

import { useAuth } from "../../lib/auth";

import { Dialog,Empty,Field,Notice,Panel,PaymentMethod,State,localDateInput,toPaise,uploadFile } from "../../components/WorkflowUI";

import { DocumentPreview } from "../../components/DocumentPreview";



export function RentalsPage(){

  const qc=useQueryClient();const {staff}=useAuth();const [params,setParams]=useSearchParams();const creating=params.get("new")==="1";const [search,setSearch]=useState("");

  const [filter,setFilter]=useState(params.get("status")??"");const [message,setMessage]=useState("");const [dialog,setDialog]=useState<{r:any;kind:string}|null>(null);const [document,setDocument]=useState<string|null>(null);

  const [collection,setCollection]=useState<any|null>(null);
  const categories=useCategoryFilter();
  const pieces=useQuery({queryKey:["pieces"],queryFn:()=>apiFetch<{pieces:{id:string;product_id:string}[]}>("/api/inventory/pieces"),enabled:!!categories.active});
  const productIds=new Map(pieces.data?.pieces.map(p=>[p.id,p.product_id]));
  const rentals=useQuery({queryKey:["rentals",filter],queryFn:()=>apiFetch<{rentals:any[]}>(`/api/rentals?status=${filter}`),refetchInterval:30000,enabled:!creating});
  const bookings=rentals.data?.rentals.filter(r=>categories.matches(productIds.get(r.piece_id)??"")&&`${r.booking_number} ${r.customer_name} ${r.piece_code}`.toLowerCase().includes(search.toLowerCase()));
  const activeRecord=params.get("booking");
  const linkedReady=!!rentals.data?.rentals.some(row=>row.id===activeRecord);
  useEffect(()=>{
    if(!activeRecord||!linkedReady)return;
    const frame=requestAnimationFrame(()=>window.document.getElementById(`booking-${activeRecord}`)?.scrollIntoView({block:"start"}));
    return()=>cancelAnimationFrame(frame);
  },[activeRecord,linkedReady]);


  const refresh=()=>{void qc.invalidateQueries();};

  if(creating)return <ReservationForm onBack={()=>setParams({})} onSaved={booking=>{
    setFilter("reserved");categories.clear();setSearch("");setParams({booking:booking.id},{replace:true});
    setMessage(`Booking ${booking.bookingNumber} saved.`);refresh();setDocument(booking.id);
  }}/>;

  return <div className="space-y-6"><div className="page-heading"><div><h1 className="text-2xl font-semibold">Rent a dress</h1><p className="text-sm text-stone-500 mt-1">Book a physical outfit, collect the balance at pickup, then inspect and settle its return.</p></div><button className="btn" onClick={()=>setParams({new:"1"})}>+ New reservation</button></div>

    <Notice error={rentals.error} message={message}/>

    <Panel title="Bookings"><div className="flex flex-wrap gap-2 mb-4">{["","reserved","picked_up","returned","settled","cancelled"].map(s=><button key={s} className={filter===s?"btn":"btn-secondary"} onClick={()=>setFilter(s)}>{s?s.replaceAll("_"," "):"All bookings"}</button>)}</div>

      <div className="list-toolbar collection-toolbar mb-4">{categories.control}<label className="list-search"><input aria-label="Search bookings" placeholder="Find a customer, booking or dress code…" value={search} onChange={e=>setSearch(e.target.value)}/></label></div>{categories.active&&<Notice error={pieces.error}/>}<div className="overflow-x-auto"><table className="data-table responsive-rentals"><thead><tr><th>Booking / customer</th><th>Dress</th><th>Dates</th><th>State</th><th>Money</th><th>Actions</th></tr></thead><tbody>{bookings?.map(r=><tr id={`booking-${r.id}`} key={r.id} className={params.get("booking")===r.id?"bg-rose-50":""}>

        <td><strong>{r.booking_number}</strong><p className="text-stone-500 mt-1">{r.customer_name}</p></td><td><Link className="text-rose-700 font-medium" to={`/dresses/${r.piece_id}`}>{r.piece_code}</Link></td>

        <td className="text-xs"><p>Pickup: {fmtDateTime(r.scheduled_pickup_at)}</p><p className="mt-1">Return: {fmtDateTime(r.scheduled_return_at)}</p></td><td><State value={r.status==="settled"?"return settled":r.status}/></td>

        <td className="money"><p className={Number(r.customer_due_paise)>0?"text-amber-800 font-semibold":""}>{Number(r.customer_due_paise)>0?`Payment due: ${fmtINR(r.customer_due_paise)}`:"No payment due"}</p><p className="text-xs text-stone-500 mt-1">Deposit: {fmtINR(r.deposit_held_paise)}</p></td><td><div className="flex gap-2 flex-wrap">

          {r.status==="reserved"&&<><button className="btn" onClick={()=>setDialog({r,kind:"pickup"})}>Pick up</button><button className="btn-secondary" onClick={()=>setDialog({r,kind:"reschedule"})}>Change dates</button>{staff?.role==="owner"&&<button className="btn-danger" onClick={()=>setDialog({r,kind:"cancel"})}>Cancel</button>}</>}

          {r.status==="picked_up"&&<><button className="btn" onClick={()=>setDialog({r,kind:"return"})}>Record return</button><button className="btn-secondary" onClick={()=>setDialog({r,kind:"reschedule"})}>Extend return date</button></>}

          {r.status==="returned"&&<button className="btn" onClick={()=>setDialog({r,kind:"settle"})}>Settle deposit</button>}

          {r.status!=="reserved"&&Number(r.customer_due_paise)>0&&r.customer_id&&
            <button className="btn-secondary" onClick={()=>setCollection(r)}>Collect balance</button>}
          <button className="btn-secondary" onClick={()=>setDocument(r.id)}>Receipts</button></div></td></tr>)}</tbody></table></div>

      {bookings?.length===0&&(!categories.active||pieces.isSuccess)&&<Empty>No matching bookings. Check the search and filters.</Empty>}

    </Panel>

    {dialog&&<RentalAction {...dialog} owner={staff?.role==="owner"} onClose={()=>setDialog(null)} onSaved={()=>{setDialog(null);refresh();setMessage("Booking updated.");}}/>}

    {collection&&<CustomerRecord customerId={collection.customer_id} rentalId={collection.id} bookingNumber={collection.booking_number} onClose={()=>setCollection(null)}/>}
    {document&&<DocumentPreview sourceId={document} onClose={()=>setDocument(null)}/>}

  </div>;

}



function RentalAction({r,kind,owner,onClose,onSaved}:{r:any;kind:string;owner:boolean;onClose:()=>void;onSaved:()=>void}){

  const [amount,setAmount]=useState(String(Number(r.customer_due_paise)/100));const [method,setMethod]=useState("upi");const [condition,setCondition]=useState("");

  const [damage,setDamage]=useState("0");const [deduct,setDeduct]=useState("0");const [reason,setReason]=useState("");

  const [pickup,setPickup]=useState(localDateInput(r.scheduled_pickup_at));const [ret,setRet]=useState(localDateInput(r.scheduled_return_at));

  const [ready,setReady]=useState("");const [cancelFee,setCancelFee]=useState("0");

  const [photos,setPhotos]=useState<string[]>([]);const [uploading,setUploading]=useState(false);const [uploadError,setUploadError]=useState<string|null>(null);

  const held=Number(r.deposit_held_paise);const deduction=Number(deduct||0)*100;

  const titles:Record<string,string>={pickup:"Inspect and hand over",return:"Inspect returned dress",settle:"Settle refundable deposit",reschedule:"Change booking dates",cancel:"Cancel booking and review refunds"};

  const action=useMutation({mutationFn:()=>{

    let body:Record<string,unknown>={};

    if(kind==="pickup")body={collectFeePaise:toPaise(amount),paymentMethod:method,conditionSummary:condition,accessories:r.accessories_json??[],photoFileIds:photos};

    if(kind==="return")body={conditionSummary:condition,damageNotes:reason,startCleaning:true,expectedReadyAt:ready?new Date(ready).toISOString():null,photoFileIds:photos};

    if(kind==="settle")body={damageChargePaise:toPaise(damage),damageReason:reason||"Approved inspection charge",depositDeductPaise:toPaise(deduct),depositRefundPaise:held-toPaise(deduct),refundMethod:method};

    if(kind==="reschedule")body={scheduledPickupAt:new Date(pickup).toISOString(),scheduledReturnAt:new Date(ret).toISOString()};

    if(kind==="cancel")body={reason,cancellationFeePaise:toPaise(cancelFee),refundFeePaise:Math.max(0,Number(r.total_paid_paise)-toPaise(cancelFee)),refundDepositPaise:held,refundMethod:method};

    return apiFetch(`/api/rentals/${r.id}/${kind}`,{method:"POST",idempotencyKey:crypto.randomUUID(),body:JSON.stringify(body)});

  },onSuccess:onSaved});

  return <Dialog title={`${titles[kind]} · ${r.booking_number}`} onClose={onClose}><form className="space-y-4" onSubmit={e=>{e.preventDefault();action.mutate();}}><Notice error={action.error??uploadError}/>

    {kind==="pickup"&&<><p className="text-sm">Rental balance to collect: <strong>{fmtINR(r.customer_due_paise)}</strong>. Deposit already held: {fmtINR(held)}.</p><Field label="Rental balance collected (₹)"><input required type="number" step="0.01" min="0" value={amount} onChange={e=>setAmount(e.target.value)}/></Field></>}

    {["pickup","return"].includes(kind)&&<Field label="Condition and accessories checked"><textarea required value={condition} onChange={e=>setCondition(e.target.value)}/></Field>}

    {["pickup","return"].includes(kind)&&<Field label="Inspection photographs (optional)"><input type="file" accept="image/jpeg,image/png,image/webp" multiple onChange={async e=>{setUploading(true);try{const uploaded=await Promise.all(Array.from(e.target.files??[]).slice(0,10).map(f=>uploadFile(f)));setPhotos(uploaded.map(p=>p.id));setUploadError(null);}catch(err){setUploadError(err instanceof Error?err.message:"Photo upload failed");}finally{setUploading(false);}}}/></Field>}

    {kind==="return"&&<><Field label="Damage / missing accessory notes"><textarea value={reason} onChange={e=>setReason(e.target.value)}/></Field><Field label="Cleaning expected to finish"><input type="datetime-local" value={ready} onChange={e=>setReady(e.target.value)}/></Field><p className="text-xs text-stone-500">The dress enters Cleaning. Inspect it and mark care complete before another handover.</p></>}

    {kind==="settle"&&<><p className="text-sm">Held deposit: <strong>{fmtINR(held)}</strong></p><Field label="Approved damage charge (₹)" hint={owner?"Record the agreed inspection charge.":"An owner must approve damage charges."}><input disabled={!owner} required min="0" step="0.01" type="number" value={damage} onChange={e=>setDamage(e.target.value)}/></Field><Field label="Deduct from deposit (₹)"><input required min="0" max={Math.min(held/100,Number(damage))} step="0.01" type="number" value={deduct} onChange={e=>setDeduct(e.target.value)}/></Field><Field label="Charge reason"><input value={reason} onChange={e=>setReason(e.target.value)}/></Field><p className="text-sm font-medium">Refund now: {fmtINR(held-deduction)}</p></>}

    {kind==="reschedule"&&<div className="grid sm:grid-cols-2 gap-3"><Field label="New pickup"><input required type="datetime-local" value={pickup} onChange={e=>setPickup(e.target.value)}/></Field><Field label="New return"><input required type="datetime-local" min={pickup} value={ret} onChange={e=>setRet(e.target.value)}/></Field></div>}

    {kind==="cancel"&&<><Field label="Cancellation reason"><textarea required minLength={2} value={reason} onChange={e=>setReason(e.target.value)}/></Field><Field label="Approved cancellation fee retained (₹)"><input required type="number" min="0" max={Number(r.agreed_rental_fee_paise)/100} step="0.01" value={cancelFee} onChange={e=>setCancelFee(e.target.value)}/></Field><p className="text-sm">Refund rental payments: {fmtINR(Math.max(0,Number(r.total_paid_paise)-Number(cancelFee||0)*100))}<br/>Refund deposit: {fmtINR(held)}</p></>}

    {["pickup","settle","cancel"].includes(kind)&&<PaymentMethod value={method} onChange={setMethod}/>}

    <div className="flex gap-2 pt-2"><button disabled={action.isPending||uploading} className="btn">Confirm {kind==="settle"?"settlement":kind}</button><button className="btn-secondary" type="button" onClick={onClose}>Back</button></div>

  </form></Dialog>;

}

