import {Link,useLocation} from "react-router-dom";
import {ImageIcon} from "lucide-react";
import {fmtINR} from "../../lib/api";
import {services,type Style} from "./Categories";

export function StylePhoto({product:p}:{product:Style}){
  return p.photo_file_id ? <img className="style-photo" src={"/api/files/"+p.photo_file_id} loading="lazy" alt={p.name}/>
    : <span className="style-photo no-photo"><ImageIcon aria-hidden size={27}/><span>No photo yet</span></span>;
}
export function ProductCollection({products,list,page,onPage,onEdit}:{
  products:Style[];list:boolean;page:number;onPage:(n:number)=>void;onEdit?:(p:Style)=>void
}){
  const {search}=useLocation();
  const size=12,pages=Math.ceil(products.length/size),current=Math.min(pages,page),start=(current-1)*size;
  if(!products.length)return <p className="panel empty-copy">No products found. Check the filters or add a product.</p>;
  const visible=products.slice(start,start+size);
  return <section className="space-y-4" aria-label="Product collection">
    <div className={list?"style-list":"style-gallery"}>
      {list&&<div className="style-row style-head" aria-hidden><span>Product</span><span>Category</span><span>Sale price</span><span>Rental fee</span><span/></div>}
      {visible.map(p=><article key={p.id} className={list?"style-row":"style-card"}>
        <Link className="style-link" to={'/products/'+p.id+search} aria-label={'View details for '+p.name}>
          <StylePhoto product={p}/>
          <span className="style-name"><strong>{p.name}</strong><small>{p.style_code}</small></span>
        </Link>
        <span className="style-category">{p.category}</span>
        {!list&&<span className="style-services">{services(p)}</span>}
        <span className="style-price"><small>Sale</small>{p.can_sell?fmtINR(p.default_sale_paise,'Not set'):'—'}</span>
        <span className="style-price"><small>Rent</small>{p.can_rent?fmtINR(p.default_rental_paise,'Not set'):'—'}</span>
        <div className="style-actions"><Link className="text-action" to={'/products/'+p.id+search}>View details</Link>
        {onEdit&&<button className="text-action" aria-label={"Edit "+p.name} onClick={()=>onEdit(p)}>Edit</button>}</div>
      </article>)}
    </div>
    <div className="flex flex-wrap gap-3 items-center justify-between text-sm">
      <span aria-live="polite">Showing {start+1}–{start+visible.length} of {products.length} products</span>
      {pages>1&&<nav aria-label="Collection pages" className="flex gap-2 items-center">
        <button className="btn-secondary" disabled={current===1} onClick={()=>onPage(current-1)}>Previous</button>
        {current} / {pages}
        <button className="btn-secondary" disabled={current===pages} onClick={()=>onPage(current+1)}>Next</button>
      </nav>}
    </div>
  </section>
}
