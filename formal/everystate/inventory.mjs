// Rebuild the source index without executing the application or reading any environment files.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync,writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
const here=fileURLToPath(new URL(".",import.meta.url));
const models=JSON.parse(readFileSync(here+"catalog.json","utf8"));
const files=execFileSync("git",["ls-files","-co","--exclude-standard","-z"],{encoding:"utf8"}).split("\0")
  .filter(f=>/^(apps\/|scripts\/|infra\/|\.github\/)/.test(f) && /\.(?:[cm]?[jt]sx?|sql|tf|ya?ml)$/.test(f) && !/(?:\/test\/|\/evals\/|\.test\.|\.d\.ts$|\/drizzle\/meta\/)/.test(f)).sort();
const lines=[["File","SHA256","Direct models","Detected sites","Source responsibility"]];
const hooks=[["File","Line","Owner","Stored value","Initial expression or type","Observed transition sites (line:expression)"]];
const clean=s=>s.replace(/[\t\r\n]+/g," ").replace(/\s+/g," ").slice(0,155).trimEnd();
for(const f of files){
 const s=readFileSync(f,"utf8"),sf=ts.createSourceFile(f,s,ts.ScriptTarget.Latest,true,f.endsWith("tsx")?ts.ScriptKind.TSX:ts.ScriptKind.TS);
 const names=Object.entries(models).filter(([,m])=>m.sources.includes(f)).map(([n])=>n);
 const line=n=>1+sf.getLineAndCharacterOfPosition(n.getStart(sf)).line;
 const definitions=[], mutations=[];
 function visit(n,owner="module"){
   if(ts.isClassDeclaration(n)&&n.name)owner=n.name.text;
   if(ts.isFunctionDeclaration(n)&&n.name)owner=(owner==="module"?"":owner+".")+n.name.text;
   if(ts.isMethodDeclaration(n)&&n.name)owner+="."+n.name.getText(sf);
   if(ts.isVariableDeclaration(n)&&ts.isIdentifier(n.name)&&n.initializer&&ts.isArrowFunction(n.initializer))owner+="."+n.name.text;
   if(ts.isVariableDeclaration(n)&&ts.isArrayBindingPattern(n.name)&&n.initializer&&ts.isCallExpression(n.initializer)&&/\buse(?:State|Reducer)$/.test(n.initializer.expression.getText(sf))){
     const [a,b]=n.name.elements;
     if(a&&b)definitions.push([line(n),owner,a.getText(sf),n.initializer.getText(sf),b.getText(sf)]);
   } else if(ts.isVariableDeclaration(n)&&ts.isIdentifier(n.name)&&n.initializer&&ts.isCallExpression(n.initializer)&&/\buseRef$/.test(n.initializer.expression.getText(sf))){
     definitions.push([line(n),owner,n.name.text+".current",n.initializer.getText(sf),n.name.text+".current"]);
   } else if(ts.isPropertyDeclaration(n)&&n.name&&!n.modifiers?.some(m=>m.kind===ts.SyntaxKind.ReadonlyKeyword)){
     definitions.push([line(n),owner,n.name.getText(sf),n.initializer?.getText(sf)??n.type?.getText(sf)??"uninitialized","this."+n.name.getText(sf)]);
   }
   if(ts.isCallExpression(n)){
     const e=n.expression.getText(sf);
     if(/(?:\bset[A-Z][A-Za-z0-9]*$|\.(?:put|delete|insert|set|update|dispatch|mutate|setState|add|remove|clear|subscribe|unsubscribe|setAlarm|deleteAlarm)$)/.test(e))
       mutations.push([line(n),e,clean(n.getText(sf)),owner]);
     if(/\.exec$/.test(e)&&n.arguments[0]&&/\b(INSERT|UPDATE|DELETE|CREATE TABLE)\b/i.test(n.arguments[0].getText(sf)))
       mutations.push([line(n),"SQL",clean(n.arguments[0].getText(sf)),owner]);
   }
   if(ts.isBinaryExpression(n)&&n.operatorToken.kind>=ts.SyntaxKind.FirstAssignment&&n.operatorToken.kind<=ts.SyntaxKind.LastAssignment)
     mutations.push([line(n),n.left.getText(sf),clean(n.getText(sf)),owner]);
   ts.forEachChild(n,c=>visit(c,owner));
 }
 const code=/\.[cm]?[jt]sx?$/.test(f);
 if(code)visit(sf);
 for(const [n,owner,field,init,setter] of definitions){
   const matches=mutations.filter(([,e,,own])=>(own===owner||own.startsWith(owner+"."))&&(e===setter||e.startsWith(setter+".")));
   hooks.push([f,n,owner,field,clean(init),matches.map(([l,,op])=>l+":"+op).join(" | ")||"via caller, initializer or ref binding"]);
 }
 for(const [n,e,op,own] of mutations){
   hooks.push([f,n,own,e,"transition site",op]);
 }
 const scope=names.length?"source-linked protocol (model abstracts this file)":
   /^scripts\/|^infra\/|^\.github\/|config\.[cm]?ts$|\/drizzle\//.test(f)?"build, configuration or schema":
   f.includes("/interfaces/")?"contract/type/validation":
   definitions.length||mutations.length?"implementation or UI state: see sites and audit map":"projection, wrapper, or no detected storage";
 lines.push([f,createHash("sha256").update(s).digest("hex"), names.join(",")||"—",definitions.length+mutations.length,scope]);
}
const tsv=rows=>rows.map(r=>r.map(v=>String(v).replace(/[\t\r\n]+/g," ")).join("\t")).join("\n")+"\n";
writeFileSync(here+"inventory.tsv",tsv(lines));writeFileSync(here+"state-sites.tsv",tsv(hooks));
console.log(lines.length-1,"source files;",hooks.length-1,"state/transition sites");
