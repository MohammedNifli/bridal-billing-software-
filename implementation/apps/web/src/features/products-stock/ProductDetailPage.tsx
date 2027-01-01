import {useState} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {Link,useLocation,useParams} from 'react-router-dom';
import {ArrowLeft,ArrowUpRight,Pencil} from 'lucide-react';
import {apiFetch,fmtINR} from '../../lib/api';
import {useAuth} from '../../lib/auth';
import {PageLoading,QueryError} from '../../components/PageState';
import {Notice,Panel,State} from '../../components/WorkflowUI';
import {StockDialog} from './ProductsStockPage';
import {ProductEdit} from './CatalogueTools';
import {StylePhoto} from './ProductCollection';
import {services,type Style} from './Categories';

type Variant={id:string;product_id:string;sku:string;size_label:string;colour_label:string;quantity:string;sale_price_paise:string|null;rental_fee_paise:string|null};
type Piece={id:string;product_id:string;piece_code:string;size_label:string;colour_label:string;maintenance_state:string;is_out:boolean;is_currently_out:boolean;is_overdue:boolean;times_rented:number;allocated_cost_paise?:string|null;rental_fee_paise:string|null;deposit_paise:string|null};

export function ProductDetailPage(){
  const {productId}=useParams(),{search}=useLocation();
  const owner=useAuth().staff?.role==='owner',qc=useQueryClient();
  const [action,setAction]=useState(''),[message,setMessage]=useState('');
  const products=useQuery({queryKey:['products'],queryFn:()=>apiFetch<{products:Style[]}>('/api/catalogue/products')});
  const stock=useQuery({queryKey:['balances'],queryFn:()=>apiFetch<{variants:Variant[]}>('/api/inventory/balances')});
  const rentals=useQuery({queryKey:['pieces'],queryFn:()=>apiFetch<{pieces:Piece[]}>('/api/inventory/pieces')});
  const back=<Link className="text-action" to={'/products'+search}><ArrowLeft size={16}/> Products & stock</Link>;
  const error=products.error||stock.error||rentals.error;
  if(error)return <>{back}<QueryError error={error} retry={()=>{void products.refetch();void stock.refetch();void rentals.refetch()}}/></>;
  if(products.isPending||stock.isPending||rentals.isPending)return <PageLoading/>;
  const all=products.data!.products,p=all.find(item=>item.id===productId);
  if(!p&&products.isFetching)return <PageLoading/>;
  if(!p)return <>{back}<p className="panel mt-4">Product not found. Check the product code in your collection.</p></>;
  const variants=stock.data!.variants.filter(x=>x.product_id===p.id);
  const pieces=rentals.data!.pieces.filter(x=>x.product_id===p.id);
  function saved(text:string){setMessage(text);setAction('');void qc.invalidateQueries()}
  return <div className="space-y-5">{back}
    <div className="page-heading"><div><h1>{p.name}</h1><p>{p.style_code} · {p.category}</p></div>
      {owner&&<button className="btn" onClick={()=>setAction('edit')}><Pencil size={16}/> Edit product</button>}
    </div>
    <Notice message={message}/>
    <div className="product-profile">
      {p.photo_file_id?<a href={'/api/files/'+p.photo_file_id} target="_blank" rel="noreferrer"><StylePhoto product={p}/></a>:<StylePhoto product={p}/>}
      <Panel title="Product details">
        <dl className="product-facts">
          <div><dt>Services</dt><dd>{services(p)}</dd></div>
          {p.can_sell&&<><div><dt>Default sale price</dt><dd>{fmtINR(p.default_sale_paise,'Not set')}</dd></div>
          <div><dt>Retail stock</dt><dd>{variants.reduce((n,x)=>n+Number(x.quantity),0)} units</dd></div></>}
          {p.can_rent&&<><div><dt>Default rental fee</dt><dd>{fmtINR(p.default_rental_paise,'Not set')}</dd></div>
          <div><dt>Refundable deposit</dt><dd>{fmtINR(p.default_deposit_paise,'Not set')}</dd></div></>}
          {(p.can_rent||pieces.length>0)&&<><div><dt>Physical dresses</dt><dd>{pieces.length}</dd></div>
          <div><dt>Times rented</dt><dd>{pieces.reduce((n,x)=>n+Number(x.times_rented),0)}</dd></div></>}
        </dl>
      </Panel>
    </div>
    <Panel title="Sizes & colours">
      {variants.length===0&&<p className="help-copy">No sizes or colours registered yet.</p>}
      {variants.map(x=><div key={x.id} className="profile-line">
        <div><strong>{x.sku}</strong><p>{x.size_label} · {x.colour_label}</p></div>
        <div>{x.quantity} retail units</div>
        {p.can_sell&&<span>Sale {fmtINR(x.sale_price_paise,'not set')}</span>}
        {p.can_rent&&<span>Rent {fmtINR(x.rental_fee_paise,'not set')}</span>}
      </div>)}
      {owner&&<div className="flex gap-3 flex-wrap mt-4"><button className="btn-secondary" onClick={()=>setAction('variant')}>Add size / colour</button>
        {p.can_sell&&variants.length>0&&<button className="btn-secondary" onClick={()=>setAction('stock')}>Opening stock</button>}</div>}
    </Panel>
    {(p.can_rent||pieces.length>0)&&<Panel title="Rental pieces" description="Check dates in Rentals before promising a dress. Open its log for bookings and care history.">
      {pieces.map(x=><div className="profile-line" key={x.id}>
        <div><strong>{x.piece_code}</strong><p>{x.size_label} · {x.colour_label}</p></div>
        <div>{x.is_overdue?<strong className="state-pill state-danger">Return overdue</strong>:x.is_out||x.is_currently_out?'With customer':<State value={x.maintenance_state}/>}<p>Rented {x.times_rented} times</p></div>
        <div>Fee {fmtINR(x.rental_fee_paise,'not set')}<p>Deposit {fmtINR(x.deposit_paise,'not set')}</p>
        {owner&&<p>Cost {fmtINR(x.allocated_cost_paise,'unknown')}</p>}</div>
        <Link className="text-action" to={'/dresses/'+x.id} state={{productId:p.id,search}}>Full dress log <ArrowUpRight size={14}/></Link>
      </div>)}
      {!pieces.length&&<p className="help-copy">No physical dresses registered.{!variants.length?' Add a size and colour first.':''}</p>}
      {owner&&p.can_rent&&variants.length>0&&<button className="btn-secondary mt-4" onClick={()=>setAction('piece')}>Register dress</button>}
    </Panel>}
    {action==='edit'?<ProductEdit product={p} products={all} onClose={()=>setAction('')} onSaved={()=>saved('Product updated.')}/>:action&&<StockDialog kind={action} products={[p]} initialProduct={p.id} variants={variants} onSaved={saved} onClose={()=>setAction('')}/>}
  </div>
}
