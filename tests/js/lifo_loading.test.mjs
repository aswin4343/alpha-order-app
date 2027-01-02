import { suggestLoading, checkLifo } from '../../src/utils/lifoLoading.js'
const rows=['A','B','C','D']; const slots=[]
rows.forEach((r,ri)=>{ for(let p=1;p<=3;p++) slots.push({code:r+p,depth:ri+1,position:p,capacity:2}) })
const stops=[{id:1,shop:'Shop A',sequence:1,boxes:3},{id:2,shop:'Shop B',sequence:2,boxes:2},{id:3,shop:'Shop C',sequence:3,boxes:4}]
let pass=0,fail=0; const t=(n,c)=>{c?pass++:fail++;console.log((c?'PASS ':'FAIL ')+n)}
const r=suggestLoading(stops,slots)
for (const b of r.boxes) console.log(`${b.shop} box ${b.boxNo}/${b.of} → ${b.slot}  (load #${b.loadSequence})`)
t('every box placed', r.boxes.length===9 && r.problems.length===0)
t('Shop A (first drop) nearest the door', r.boxes.filter(b=>b.shop==='Shop A').every(b=>b.depth===1))
t('Shop C (last drop) loaded first', r.boxes.find(b=>b.loadSequence===1).shop==='Shop C')
t('Shop A loaded last', r.boxes.find(b=>b.loadSequence===9).shop==='Shop A')
t('suggestion is LIFO-safe', checkLifo(r.boxes).length===0)
t('no slot over capacity', Object.values(r.boxes.reduce((m,b)=>(m[b.slot]=(m[b.slot]||0)+1,m),{})).every(n=>n<=2))
t('no two shops share a slot', Object.values(r.boxes.reduce((m,b)=>((m[b.slot]=m[b.slot]||new Set()).add(b.shop),m),{})).every(s=>s.size===1))
const moved=r.boxes.map(b=>b.shop==='Shop A'&&b.boxNo===1?{...b,slot:'D1',depth:4}:b)
t('moving a first-drop box deep is flagged', checkLifo(moved).length===1)
const tight=suggestLoading([{id:1,shop:'X',sequence:1,boxes:30}],slots); t('overload reported, not hidden', tight.problems.length===6)
const mixed=suggestLoading(stops,slots,{mixShops:true}); t('with mixing on, Shop B shares A2 with Shop A', mixed.boxes.find(b=>b.shop==='Shop B'&&b.boxNo===1).slot==='A2' && checkLifo(mixed.boxes).length===0)
console.log(pass+' passed, '+fail+' failed')
