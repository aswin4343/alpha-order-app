import { loadShopPriceApprovals } from '/home/claude/v235/v3app/src/utils/cloudSync.js'
import { db } from './fake_supabase.js'
const U1='fdcd06cd-de8d-4f99-9dee-07e6c74ceb04', U2='11111111-2222-3333-4444-555555555555', U3='21111111-2222-3333-4444-555555555555', U4='31111111-2222-3333-4444-555555555555'
db.customers=[{id:U1,shop_name:'ISTHANBUL,ATTINGAL',route:'EXP : ATTINGAL'},{id:U2,shop_name:'SAME NAME',route:'A'},{id:U3,shop_name:'SAME NAME',route:'B'},{id:U4,shop_name:'MOVED',route:'NEW'}]
db.shop_price_approvals=[{customer_id:U1,product_id:'pS',approved_price:320,status:'approved',price_revision_id:'r1',revision_number:1},{customer_id:U3,product_id:'pX',approved_price:50,status:'approved'},{customer_id:U4,product_id:'pM',approved_price:9,status:'approved'}]
let pass=0,fail=0; const t=(n,c)=>{c?pass++:fail++; console.log((c?'PASS ':'FAIL ')+n)}
t('device id + name/route finds ISTHANBUL ₹320', (await loadShopPriceApprovals('c_412','ISTHANBUL,ATTINGAL','EXP : ATTINGAL')).get('pS')?.[0]?.price===320)
t('cloud_ id still works', (await loadShopPriceApprovals('cloud_'+U1)).get('pS')?.[0]?.price===320)
t('plain uuid still works', (await loadShopPriceApprovals(U1)).size===1)
t('two shops same name: route picks the right one', (await loadShopPriceApprovals('c_1','SAME NAME','B')).get('pX')?.[0]?.price===50)
t('two shops same name, unknown route: no guess', (await loadShopPriceApprovals('c_2','SAME NAME','Z')).size===0)
t('route changed, unique name: found by name', (await loadShopPriceApprovals('c_3','MOVED','OLD')).get('pM')?.[0]?.price===9)
t('unknown shop: empty', (await loadShopPriceApprovals('c_4','NOBODY','X')).size===0)
t('no id, no name: empty', (await loadShopPriceApprovals(null)).size===0)
console.log(`${pass} passed, ${fail} failed`)
