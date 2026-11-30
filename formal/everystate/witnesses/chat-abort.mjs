// Run the actual two JSX expressions without starting an LLM run. TypeScript is
// used to locate the handlers; no copy of the application transition is embedded.
import ts from "typescript";
import vm from "node:vm";
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
const source=readFileSync(new URL("../../../apps/web/client/chatbar.tsx",import.meta.url),"utf8");
const file=ts.createSourceFile("chatbar.tsx",source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
let submit,readonly,change;
function visit(n) {
  if(ts.isJsxOpeningElement(n)||ts.isJsxSelfClosingElement(n)){
    const attrs=new Map(n.attributes.properties.filter(ts.isJsxAttribute).map(a=>[a.name.getText(file),a.initializer]));
    const expr=k=>attrs.get(k)?.expression?.getText(file);
    if(n.tagName.getText(file)==="form"&&attrs.get("className")?.text==="chat-composer")submit=expr("onSubmit");
    if(n.tagName.getText(file)==="textarea"){readonly=expr("readOnly");change=expr("onChange");}
  }
  ts.forEachChild(n,visit);
}
visit(file);
assert(submit&&readonly&&change);
const reply=Promise.withResolvers(), composer={draft:"stop",admitting:false};
let requests=0;
const ctx=vm.createContext({busy:true,composer,id:"me",decide:{isPending:false},replyTarget:{kind:"message"},
  client:{abort:()=>{requests++;return reply.promise;}},setDraft:(_id,text)=>{composer.draft=text;}});
function run(s){return vm.runInContext("("+s+")",ctx);}
run(submit)({preventDefault(){}});
assert.equal(requests,1);assert.equal(run(readonly),false);
run(change)({target:{value:"next draft"}});assert.equal(composer.draft,"next draft");
reply.resolve();await reply.promise;await Promise.resolve();
assert.equal(composer.draft,"next draft");
console.log("The chat form's actual abort acknowledgement preserved the newer draft.");
