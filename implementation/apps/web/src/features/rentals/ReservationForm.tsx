import {useCategoryFilter} from "../products-stock/Categories";
import {useEffect,useRef,useState} from "react";
import {useMutation,useQuery} from "@tanstack/react-query";
import {ArrowLeft} from "lucide-react";
import {Dialog,Field,Notice,Panel,SaveGuidance,toPaise,type SaveIssue} from "../../components/WorkflowUI";
import {SearchPicker} from "../../components/SearchPicker";
import {apiFetch,fmtINR} from "../../lib/api";
import {AddCustomerDialog,type CustomerChoice} from "../customers/AddCustomerDialog";
import {ProductPhoto} from "../products-stock/ProductPhoto";

type RentalPiece={
  id:string;
  piece_code:string;
  product_name:string;
  product_id:string;
  maintenance_state:string;
  rental_fee_paise:number|string|null;
  deposit_paise:number|string|null;
};
type Availability={available:boolean;cleaningBufferHours:number};

function money(value:string){
  try{return toPaise(value);}
  catch{return undefined;}
}

export function ReservationForm({onBack,onSaved}:{
  onBack:()=>void;onSaved:(reservation:{id:string;bookingNumber:string})=>void;
}){
  const heading=useRef<HTMLHeadingElement>(null);
  const submitting=useRef(false);
  const [pickup,setPickup]=useState("");
  const [returnAt,setReturnAt]=useState("");
  const [piece,setPiece]=useState<RentalPiece|null>(null);
  const [customer,setCustomer]=useState<CustomerChoice|null>(null);
  const [customerSearch,setCustomerSearch]=useState("");
  const [query,setQuery]=useState("");
  const [adding,setAdding]=useState(false);
  const [discard,setDiscard]=useState(false);
  const [customerMessage,setCustomerMessage]=useState("");
  const [fee,setFee]=useState("");
  const [advance,setAdvance]=useState("0");
  const [deposit,setDeposit]=useState("0");
  const [method,setMethod]=useState("");
  const [confirmed,setConfirmed]=useState("");

  useEffect(()=>{heading.current?.focus();},[]);
  useEffect(()=>{
    const timeout=setTimeout(()=>setQuery(customerSearch.trim()),180);
    return()=>clearTimeout(timeout);
  },[customerSearch]);

  const customers=useQuery({
    queryKey:["customers",query],
    queryFn:()=>apiFetch<{customers:CustomerChoice[]}>(`/api/customers?q=${encodeURIComponent(query)}`),
  });
  const billing=useQuery({
    queryKey:["business-settings"],
    queryFn:()=>apiFetch<{settings:{tax_mode:string;default_tax_rate_bps:number;sample_mode:boolean}|null}>("/api/settings"),
  });
  const categories=useCategoryFilter();
  const pieces=useQuery({queryKey:["pieces"],queryFn:()=>apiFetch<{pieces:RentalPiece[]}>("/api/inventory/pieces")});
  const datesValid=!!pickup&&!!returnAt&&new Date(returnAt)>new Date(pickup);
  const pieceId=piece?.id;
  const availability=useQuery({
    queryKey:["availability",pieceId,pickup,returnAt],
    enabled:!!pieceId&&datesValid,
    queryFn:()=>{
      const params=new URLSearchParams({pieceId:pieceId!,pickup:new Date(pickup).toISOString(),return:new Date(returnAt).toISOString()});
      return apiFetch<Availability>(`/api/rentals/availability?${params}`);
    },
  });

  const feePaise=money(fee),advancePaise=money(advance),depositPaise=money(deposit);
  const settings=billing.data?.settings;
  const rentalTax=feePaise!==undefined&&settings?.tax_mode==="exclusive"
    ?Math.round(feePaise*Number(settings.default_tax_rate_bps)/10000):0;
  const totalFee=feePaise===undefined||!settings?undefined:feePaise+rentalTax;
  const received=(advancePaise??0)+(depositPaise??0);
  const confirmationKey=JSON.stringify([customer?.id,pieceId,pickup,returnAt,advancePaise,depositPaise,method]);
  const recheckPayment=received>0&&confirmed!==confirmationKey;
  const issue:SaveIssue|undefined=(()=>{
    if(!pickup)return {message:"Enter the pickup date and time.",target:"rental-pickup"};
    if(!datesValid)return {message:"Enter a return time after pickup.",target:"rental-return"};
    if(!piece)return {message:"Choose the dress to reserve.",target:"rental-dress"};
    if(availability.isFetching)return {message:"Checking whether the dress is available…"};
    if(!availability.data?.available||availability.isError)return {message:"Check availability before saving.",target:"rental-availability"};
    if(!customer)return {message:"Choose the customer for this booking.",target:"rental-customer"};
    if(feePaise===undefined)return {message:"Enter the agreed rental fee.",target:"rental-fee"};
    if(totalFee===undefined||billing.isError)return {message:billing.isPending?"Checking billing settings…":"The shop’s billing settings couldn’t be loaded."};
    if(settings?.tax_mode==="unconfigured"&&!settings.sample_mode)return {message:"Ask the owner to finish tax setup in Settings."};
    if(advancePaise===undefined||advancePaise>totalFee)return {message:"Enter an advance up to the total rental fee.",target:"rental-advance"};
    if(depositPaise===undefined)return {message:"Enter the deposit received, or 0 if none.",target:"rental-deposit"};
    if(received>0&&!method)return {message:"Choose how the customer paid.",target:"rental-method"};
    if(recheckPayment)return {message:"Confirm the money you received.",target:"rental-confirm-payment"};
  })();

  const reserve=useMutation({
    mutationFn:()=>apiFetch<{result:{id:string;bookingNumber:string}}>("/api/rentals/reserve",{
      method:"POST",idempotencyKey:crypto.randomUUID(),
      body:JSON.stringify({customerId:customer!.id,pieceId:pieceId,
        scheduledPickupAt:new Date(pickup).toISOString(),scheduledReturnAt:new Date(returnAt).toISOString(),
        agreedRentalFeePaise:feePaise,advancePaise,depositPaise,paymentMethod:received?method:"cash"}),
    }),
    onSuccess:r=>onSaved(r.result),
    onError:()=>{void availability.refetch();},
    onSettled:()=>{submitting.current=false;},
  });
  const available=availability.data?.available&&!availability.isError&&!availability.isFetching;
  const customerChoice=(c:CustomerChoice)=>({id:c.id,label:[c.full_name,c.phone_raw].filter(Boolean).join(" · ")});
  const pieceChoice=(p:RentalPiece)=>({id:p.id,label:`${p.piece_code} · ${p.product_name}`,code:p.piece_code});
  const suggestedDeposit=Number(piece?.deposit_paise??0);

  return <div className="reservation-page space-y-6">
    <div>
      <button type="button" className="text-action reservation-back" disabled={reserve.isPending}
        onClick={()=>pickup||returnAt||piece||customer?setDiscard(true):onBack()}><ArrowLeft size={16}/> Back to bookings</button>
      <h1 ref={heading} tabIndex={-1}>New reservation</h1>
    </div>
    <Notice error={customers.error??pieces.error}/>
    <form className="reservation-layout" onSubmit={e=>{
      e.preventDefault();
      if(issue||submitting.current)return;
      submitting.current=true;
      reserve.mutate();
    }}>
      <fieldset disabled={reserve.isPending} className="reservation-fields space-y-5">
        <Panel title="Dates and dress">
          <div className="space-y-4">
            <div className="grid sm:grid-cols-2 gap-4">
              <div id="rental-pickup"><Field label="Pickup date and time"><input type="datetime-local" required value={pickup} onChange={e=>setPickup(e.target.value)}/></Field></div>
              <div id="rental-return"><Field label="Return date and time"><input type="datetime-local" required min={pickup} value={returnAt} onChange={e=>setReturnAt(e.target.value)}/></Field></div>
            </div>
            <div id="rental-dress">
              {categories.control&&<div className="mb-3 flex items-center gap-3 flex-wrap text-sm">Filter dress choices {categories.control}</div>}
              <SearchPicker label="Physical dress" placeholder="Search by dress name or piece code" loading={pieces.isPending} error={pieces.isError}
                selected={piece?pieceChoice(piece):undefined}
                choices={(pieces.data?.pieces??[]).filter(p=>p.maintenance_state!=="retired"&&categories.matches(p.product_id)).map(pieceChoice)}
                onSelect={choice=>{
                  const next=pieces.data?.pieces.find(p=>p.id===choice?.id)??null;
                  setPiece(next);
                  setFee(next?.rental_fee_paise!=null?String(Number(next.rental_fee_paise)/100):"");
                  setDeposit("0");
                }}/>
            </div>
            <ProductPhoto id={piece?.product_id}/>
            {piece&&datesValid&&<div id="rental-availability" tabIndex={-1} className="reservation-availability">
              {availability.isFetching?<p role="status">Checking availability…</p>:availability.isError?
                <><Notice error="Couldn’t check availability."/><button className="text-action" type="button" onClick={()=>void availability.refetch()}>Check again</button></>:
                availability.data&&<Notice error={available?undefined:"This dress is unavailable for these dates. Try another dress or change the dates."}
                  message={available?`Available for these dates · includes a ${availability.data.cleaningBufferHours}-hour cleaning buffer`:null}/>}
            </div>}
          </div>
        </Panel>
        <Panel title="Customer">
          <div id="rental-customer">
            <SearchPicker label="Customer name or phone" placeholder="Search existing customers"
              selected={customer?customerChoice(customer):undefined} query={customerSearch} onQuery={setCustomerSearch}
              loading={customers.isFetching||query!==customerSearch.trim()} error={customers.isError}
              choices={(customers.data?.customers??[]).map(customerChoice)}
              onSelect={choice=>{setCustomer(customers.data?.customers.find(c=>c.id===choice?.id)??null);setCustomerMessage("");}}/>
          </div>
          <div className="mt-3"><Notice message={customerMessage}/><button type="button" className="btn-secondary" onClick={()=>setAdding(true)}>Add customer</button></div>
        </Panel>
        <Panel title="Rental fee and payment" description="Enter the money you actually received. The refundable deposit is kept separate from the rental fee.">
          <div className="grid sm:grid-cols-2 gap-4">
            <div id="rental-fee"><Field label="Agreed rental fee (₹)"><input type="number" min="0" step="0.01" required value={fee} onChange={e=>setFee(e.target.value)}/></Field></div>
            <div id="rental-advance"><Field label="Rental advance received (₹)"><input type="number" min="0" step="0.01" required value={advance} onChange={e=>setAdvance(e.target.value)}/></Field></div>
            <div id="rental-deposit">
              <Field label="Refundable deposit received (₹)"><input type="number" min="0" step="0.01" required value={deposit} onChange={e=>setDeposit(e.target.value)}/></Field>
              {suggestedDeposit>0&&depositPaise!==suggestedDeposit&&<button type="button" className="text-action mt-2" onClick={()=>setDeposit(String(suggestedDeposit/100))}>Use suggested deposit of {fmtINR(suggestedDeposit)}</button>}
            </div>
            {received>0&&<div id="rental-method"><Field label="Payment method"><select value={method} onChange={e=>setMethod(e.target.value)} required>
              <option value="">Choose how the customer paid</option><option value="cash">Cash</option><option value="upi">UPI</option><option value="bank_other">Bank / other</option>
            </select></Field></div>}
            {received>0&&method&&<label className="reservation-confirmation sm:col-span-2">
              <input id="rental-confirm-payment" type="checkbox" checked={!recheckPayment} onChange={e=>setConfirmed(e.target.checked?confirmationKey:"")}/>
              I received {fmtINR(received)} from the customer.
            </label>}
          </div>
        </Panel>
      </fieldset>
      <aside className="reservation-summary panel" aria-label="Booking summary">
        <h2 className="font-semibold">Booking summary</h2>
        {piece&&<p className="reservation-summary-piece text-sm">{piece.piece_code} · {piece.product_name}</p>}
        <dl className="reservation-amounts" aria-live="polite">
          <div><dt>Received now</dt><dd>{fmtINR(received)}</dd></div>
          <div><dt>Rental fee due at pickup</dt><dd>{totalFee===undefined?"—":fmtINR(Math.max(0,totalFee-(advancePaise??0)))}</dd></div>
          <div><dt>Refundable deposit held</dt><dd>{fmtINR(depositPaise??0)}</dd></div>
        </dl>
        {rentalTax>0&&<p className="text-xs text-stone-600">The rental fee due includes {fmtINR(rentalTax)} added tax.</p>}
        <Notice error={reserve.error}/>
        <SaveGuidance issue={issue}/>
        <button className="btn w-full" disabled={!!issue||reserve.isPending}>{reserve.isPending?"Saving…":"Reserve and save receipt"}</button>
      </aside>
    </form>
    {adding&&<AddCustomerDialog onClose={()=>setAdding(false)} onSaved={(choice,duplicate)=>{
      setCustomer(choice);setAdding(false);setCustomerSearch("");
      setCustomerMessage(duplicate?"Customer saved. Another customer has the same phone number. Check the name before reserving.":"");
    }}/>}
    {discard&&<Dialog title="Leave this reservation?" onClose={()=>setDiscard(false)}>
      <p className="mb-4">The booking details you entered will be cleared.</p>
      <div className="dialog-footer"><button className="btn-secondary" onClick={()=>setDiscard(false)}>Continue reservation</button><button className="btn-danger" onClick={onBack}>Discard and go back</button></div>
    </Dialog>}
  </div>;
}
