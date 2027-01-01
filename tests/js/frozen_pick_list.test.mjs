import { buildFrozenPickListPdf, frozenTotals, frozenByShop, filterByRoutes } from '/home/claude/v237/v3app/src/utils/frozenPickListPdf.js'
import fs from 'fs'
const rows=[]
const shops=[['OLAPPURA STORE KURAKKANI','STD : VARKKALA-EDAVA','Siyad'],['VILAYIL BAKE & PACK VARKALA','STD : VARKKALA-EDAVA','Siyad'],['CENTURY SUPERMARKET , PERUMATHURA','STD : PUTHENCHANTHA - PERUMATHURA','Nadheer'],['NAIMA RESTAURANT PERUMATHURA','STD : PUTHENCHANTHA - PERUMATHURA','Nadheer'],['ROYAL CLUB HOUSE RESTAURANT,MARAKKADAMUKK, PALACHIRA','EXP : VARKALA','Anjali']]
const prods=['FRIES HUNGRITOS 6MM-2.5KG','CHICKEN NUGGETS 1KG DELICIOUS-55PCS','ZIPPY MOMOS  CHICKEN 500GM','SHOESTRING FRENCH FRIES 7MM 2.5KG FUN WAVE']
shops.forEach((s,i)=>{ for(let k=0;k<1+(i%2);k++) rows.push({itemId:i*10+k,deliveryId:'d'+i,shop:s[0],route:s[1],rep:s[2],product:prods[(i+k)%4],qty:2+k+i,unit:'Piece'}) })
let pass=0,fail=0; const t=(n,c)=>{c?pass++:fail++;console.log((c?'PASS ':'FAIL ')+n)}
const tot=frozenTotals(rows)
t('totals add same product across shops', tot.find(x=>x.product==='CHICKEN NUGGETS 1KG DELICIOUS-55PCS').qty===rows.filter(r=>r.product.startsWith('CHICKEN')).reduce((a,r)=>a+r.qty,0))
t('totals count shops', tot.every(x=>x.shops>=1))
t('sum of totals = sum of lines', tot.reduce((a,x)=>a+x.qty,0)===rows.reduce((a,r)=>a+r.qty,0))
t('units kept separate', frozenTotals([{product:'A',unit:'Piece',qty:1,deliveryId:1},{product:'A',unit:'Box',qty:1,deliveryId:2}]).length===2)
const g=frozenByShop(rows); t('grouped by route', g.length===3); t('every line placed once', g.reduce((a,x)=>a+x.shops.reduce((b,s)=>b+s.items.length,0),0)===rows.length)
t('route filter', filterByRoutes(rows,['EXP : VARKALA']).length===1 && filterByRoutes(rows,[]).length===rows.length)
const doc=buildFrozenPickListPdf(rows,{routesLabel:'All routes',printedBy:'Jithin 1'})
fs.writeFileSync('/tmp/prev/frozen.pdf', Buffer.from(doc.output('arraybuffer')))
const big=[]; for(let i=0;i<60;i++) big.push({...rows[i%rows.length], deliveryId:'x'+i, shop:'SHOP '+i, itemId:i})
const d2=buildFrozenPickListPdf(big,{}); t('long list flows onto more pages', d2.getNumberOfPages()>1)
t('empty list still builds', buildFrozenPickListPdf([],{}).getNumberOfPages()===1)
console.log(pass+' passed, '+fail+' failed')
