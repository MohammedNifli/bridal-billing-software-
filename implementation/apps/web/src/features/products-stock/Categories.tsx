import {useQuery} from '@tanstack/react-query';
import {apiFetch} from '../../lib/api';
import { useId, useRef, useState } from "react";

export type Style = {
  id:string; name:string; category:string; style_code:string; photo_file_id:string|null;
  can_sell:boolean; can_rent:boolean; can_customize:boolean;
  default_sale_paise:string|null; default_rental_paise:string|null; default_deposit_paise:string|null;
};

export const cleanCategory=(s:string)=>s.normalize("NFKC").trim().replace(/\s+/g," ");
export const categoryKey=(s:string)=>cleanCategory(s).toLowerCase();
export function categoryNames(products:Style[]){
  const names=new Map<string,string>();
  for(const {category} of products){
    const key=categoryKey(category);
    if(key&&!names.has(key)) names.set(key,cleanCategory(category));
  }
  return [...names.values()].sort((a,b)=>a.localeCompare(b));
}
export function canonicalCategory(products:Style[],input:string){
  const value=cleanCategory(input);
  if(!value||value.length>80) throw new Error("Enter a category between 1 and 80 characters.");
  return categoryNames(products).find(s=>categoryKey(s)===categoryKey(value))??value;
}
export function CategoryField({products,value,onChange}:{products:Style[];value:string;onChange:(s:string)=>void}){
  const id=useId(),input=useRef<HTMLInputElement>(null),names=categoryNames(products);
  const existing=names.find(s=>categoryKey(s)===categoryKey(value));
  return <div className="field">
    <div className="flex items-center justify-between gap-2">
      <label htmlFor={id}>Category</label>
      <button type="button" className="text-action text-xs" onClick={()=>{onChange("");input.current?.focus();}}>+ Add category</button>
    </div>
    <input ref={input} id={id} list={id+"-choices"} required maxLength={80} placeholder="Choose or type a new category"
      value={value} onChange={e=>onChange(e.target.value)} aria-describedby={id+"-hint"}
      onBlur={()=>onChange(existing??cleanCategory(value))}/>
    <datalist id={id+"-choices"}>{names.map(s=><option key={s} value={s}/>)}</datalist>
    <small id={id+"-hint"}>{existing?"Using "+existing:cleanCategory(value)?"New category · saved with this product":"Type a name to search or create a category."}</small>
  </div>
}
export function CategoryFilter({products,value,onChange}:{products:Style[];value:string;onChange:(s:string)=>void}){
  return <select className="category-filter" aria-label="Filter by category" value={value} onChange={e=>onChange(e.target.value)}>
    <option value="">All categories</option>
    {categoryNames(products).map(name=><option key={name} value={categoryKey(name)}>{name}</option>)}
  </select>
}
export function useCategoryFilter(){
  const [value,setValue]=useState("");
  const {data}=useQuery({queryKey:["products"],queryFn:()=>apiFetch<{products:Style[]}>("/api/catalogue/products")});
  const products=data?.products??[];
  const active=products.some(p=>categoryKey(p.category)===value)?value:"";
  const allowed=new Set(products.filter(p=>categoryKey(p.category)===active).map(p=>p.id));
  return {
    control:products.length?<CategoryFilter products={products} value={active} onChange={setValue}/>:null,
    matches:(id:string)=>!active||allowed.has(id),
    clear:()=>setValue(""),
    active
  };
}
export function services(p:Style){
  return [p.can_sell&&"Sale",p.can_rent&&"Rental",p.can_customize&&"Tailoring"].filter(Boolean).join(" · ")||"No services selected";
}
