// Run after building @boutique/web. All HTTP requests are fulfilled in memory.
const {chromium}=require("playwright");
const assert=require("node:assert/strict");
const path=require("node:path");
const dist=path.resolve(__dirname,"../apps/web/dist");
const products=Array.from({length:14},(_,i)=>({
  id:String(i),name:i?"Dress "+i:"Noor lehenga",style_code:"RL-"+i,
  category:i?"Gown":"Lehenga",can_sell:true,can_rent:true,can_customize:false,
  default_sale_paise:4500000,default_rental_paise:450000,default_deposit_paise:200000
}));
const variant={id:"v1",product_id:"0",product_name:"Noor lehenga",size_label:"M",colour_label:"Ruby",sku:"NOOR-M",quantity:3,sale_price_paise:4500000,rental_fee_paise:450000,can_sell:true};
let role="owner";
const errors=[];
(async()=>{
 const browser=await chromium.launch({...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{})});
 try{
 const p=await browser.newPage({viewport:{width:1440,height:900}});
 p.setDefaultTimeout(3500);
 p.on("pageerror",e=>errors.push(e.message));
 await p.route("**/*",route=>{
   const req=route.request(),url=new URL(req.url()),key=url.pathname;
   if(url.host!=="atelier.invalid")return route.abort();
   if(!key.startsWith("/api/"))return route.fulfill({path:path.join(dist,/^\/assets\/[\w.-]+$/.test(key)?key:"index.html")});
   if(req.method()==="POST"&&key==="/api/catalogue/products"){
     const body=req.postDataJSON();
     products.push({...products[0],id:"new"+products.length,name:body.name,category:body.category,style_code:body.styleCode});
     return route.fulfill({json:{product:products.at(-1)}});
   }
   const data={
    "/api/auth/me":{staff:{id:"s",fullName:"Meera Nair",role}},
    "/api/finance/accounts":{accounts:[],suppliers:[],customers:[]},
    "/api/finance/ledger":{opening_paise:0,debit_paise:0,credit_paise:0,closing_paise:0,rows:[],count:0},
    "/api/customers":{customers:[]},"/api/sales":{sales:[]},
    "/api/notifications":{unreadCount:2},"/api/settings":{settings:{business_name:"Atelier"}},
    "/api/reports/dresses":{dresses:[{id:"p1",pieceCode:"RL-R01",productName:"Noor lehenga",timesRented:3,rentalFeeBilledPaise:1500000,performedFeeCollectedPaise:1000000,customerTotalDuePaise:500000,amountStillToRecoverPaise:2500000}]},
    "/api/inventory/movements":{movements:Array.from({length:13},(_,i)=>({id:String(i),sku:"NOOR-M",occurred_at:"2026-12-30T07:00:00Z",movement_type:i?"opening_stock":"sale",signed_qty:i?"1":"-1",source_key:"INV-"+i,actor_name:"Meera"}))},
    "/api/catalogue/products":{products},"/api/inventory/balances":{variants:[variant],materials:[]},
    "/api/inventory/pieces":{pieces:[{...variant,id:"p1",piece_code:"RL-R01",times_rented:3,maintenance_state:"available",is_overdue:true,deposit_paise:200000,allocated_cost_paise:3500000}]}
   };
   if(!data[key])errors.push("Unexpected request "+key);
   return route.fulfill({json:data[key]||{}});
 });
 const btn=name=>p.getByRole("button",{name,exact:true});
 const open=()=>p.getByRole("link",{name:"View details for Noor lehenga"}).click();
 async function check(width,name){
   await p.setViewportSize({width,height:900});
   await p.waitForTimeout(120);
   assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),name+" overflow at "+width);
   if(process.env.CAPTURE_PRODUCTS)await p.screenshot({path:path.resolve(__dirname,"../.runtime/"+name+width+".png")});
 }
 await p.goto("http://atelier.invalid/products");
 await btn("List").waitFor().catch(async e=>{console.error((await p.locator("body").innerText()).slice(0,500));throw e});
 await check(1440,"catalogue");
 await p.locator("header").getByRole("button",{name:"Dark mode"}).waitFor();
 const link=name=>p.getByRole("navigation").getByRole("link",{name,exact:true});
 await link("Dress performance").click();
 await p.getByText("RL-R01 Noor lehenga").waitFor();
 await check(1440,"performance");
 await btn("Dark mode").click();
 await p.reload();
 await p.getByText("RL-R01 Noor lehenga").waitFor();
 assert.equal(await p.locator("html").getAttribute("data-theme"),"dark");
 await check(390,"performance");
 await btn("Open navigation").click();
 await link("Stock movements").click();
 await p.getByText("INV-0",{exact:true}).waitFor();
 await check(390,"movement");
 await btn("Next").click();
 await p.getByText("INV-12",{exact:true}).waitFor();
 await p.getByLabel("Movement direction").selectOption("out");
 assert.equal(await p.locator("tbody tr").count(),1);
 await check(1440,"movement");
 await link("Ledgers").click();
 await p.getByRole("heading",{name:"Account ledger"}).waitFor();
 await check(1440,"ledgers");
 await link("New bill").click();
 await p.getByLabel("Filter by category").waitFor();
 await check(1440,"billing");
 await check(390,"billing");
 assert.equal(await p.locator(".checkout-review").evaluate(el=>getComputedStyle(el).position),"static");
 await btn("Light mode").click();
 await btn("Dark mode").click();
 await p.setViewportSize({width:1440,height:900});
 await link("Products & stock").click();
 await btn("List").waitFor();
 await check(1440,"dark");
 await btn("Add product").click();
 await check(390,"dialog");
 await p.keyboard.press("Escape");
 await p.setViewportSize({width:1440,height:900});
 await btn("Light mode").click();
 assert.equal(await p.locator("html").getAttribute("data-theme"),"light");
 await btn("Next").click();
 await p.getByText("Showing 13–14 of 14 products").waitFor();
 assert.equal(await p.locator(".style-card").count(),2);
 await p.getByLabel("Filter by category").selectOption("lehenga");
 await btn("List").click();
 await p.locator(".style-list").waitFor();
 assert.equal(await p.locator("article").count(),1);
 await open();
 await p.getByText("Return overdue",{exact:true}).waitFor();
 assert((await p.getByText("Full dress log").getAttribute("href")).endsWith("/dresses/p1"));
 for(const width of [1440,1024,390,320])await check(width,"product");
 await p.getByRole("main").getByText("Products & stock").click();
 await check(390,"list");
 assert.equal(await p.getByLabel("Filter by category").inputValue(),"lehenga");
 await btn("Gallery").click();
 await check(320,"catalogue");
 await btn("Add product").click();
 await p.getByLabel("Product name").fill("Jasmine");
 await p.getByLabel("Product code").fill("JA-1");
 await p.getByLabel("Category",{exact:true}).fill("  gOWn ");
 await p.getByLabel("Sale",{exact:true}).check();
 await btn("Save product").click();
 await p.getByRole("heading",{name:"Jasmine"}).waitFor();
 assert.equal(products.at(-1).category,"Gown");
 await p.getByRole("main").getByText("Products & stock").click();
 await btn("Add product").click();
 await p.getByLabel("Product name").fill("Pearl");
 await p.getByLabel("Product code").fill("PE-1");
 await btn("+ Add category").click();
 await p.getByLabel("Category",{exact:true}).fill("  Bridal   saree ");
 await p.getByLabel("Sale",{exact:true}).check();
 await btn("Save product").click();
 await p.getByRole("heading",{name:"Pearl"}).waitFor();
 assert.equal(products.at(-1).category,"Bridal saree");
 await p.getByRole("main").getByText("Products & stock").click();
 await p.getByLabel("Filter by category").selectOption("bridal saree");
 await p.getByRole("link",{name:"View details for Pearl"}).waitFor();
 assert.equal(await p.locator(".style-card").count(),1);
 role="counter";
 await p.goto("http://atelier.invalid/products/0");
 await p.getByText("Return overdue",{exact:true}).waitFor();
 assert.equal(await btn("Edit product").count(),0);
 assert.equal(await p.getByText(/Cost ₹/).count(),0);
 await p.goto("http://atelier.invalid/products/missing");
 await p.getByText(/Product not found/).waitFor();
 assert.deepEqual(errors,[]);
 console.log("Product workspace checks passed");
 }finally{await browser.close()}
})().catch(e=>{console.error(e,errors);process.exitCode=1});
