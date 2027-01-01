import fs from 'fs'
const src=fs.readFileSync('/home/claude/v237/v3app/src/context/AppContext.jsx','utf8')
const fn=src.slice(src.indexOf('async function syncProductsFromCloud'), src.indexOf('// Download the shared customer list'))
let store={}, meta={version:5,product_count:948}, downloads=0, saved=null
globalThis.localStorage={getItem:k=>store[k]??null,setItem:(k,v)=>{store[k]=v},removeItem:k=>{delete store[k]}}
const cloud=[{id:'p290',name:'TOMATO SAUCE 1KG FRUITOMANS',retail:70,wholesale:68,current_price_revision_id:123,price_version:1}]
const bulkPut=async(_,r)=>{saved=r}
const CAT_VERSION_KEY='atl_catalogue_version'
const mod={getCatalogueMeta:async()=>meta,fetchAllCloudProducts:async()=>{downloads++;return cloud}}
const f=new Function('bulkPut','CAT_VERSION_KEY','mod', fn.replace("await import('../utils/cloudSync.js')","mod")+'; return syncProductsFromCloud')(bulkPut,CAT_VERSION_KEY,mod)
let pass=0,fail=0; const t=(n,c)=>{c?pass++:fail++;console.log((c?'PASS ':'FAIL ')+n)}
const seed=[{id:'p290',name:'TOMATO SAUCE 1KG FRUITOMANS',retail:null}]
store[CAT_VERSION_KEY]='5'
let r=await f(seed); t('starter list + version says up to date → downloads anyway', downloads===1 && r && r[0].retail===70)
r=await f(cloud); t('real catalogue, same version → no download', downloads===1 && r===null)
meta.version=6; r=await f(cloud); t('new catalogue version → downloads', downloads===2 && r)
store={}; r=await f(seed); t('first launch (no version) → downloads', downloads===3 && r)
console.log(pass+' passed, '+fail+' failed')
