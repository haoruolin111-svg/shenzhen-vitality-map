/** Repair model-produced strong delimiters without changing facts or code samples. */
export function normalizeStrongMarkdown(text:string){
  return text.split(/(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`)/g).map((part,i)=>i%2?part:part.replace(/(?<![\\*])\*\*([^*\n]+?)\*\*(?!\*)/g,(whole,inside:string,offset:number,source:string)=>{
    const value=inside.trim();if(!value)return whole;
    const following=source.slice(offset+whole.length,offset+whole.length+1);
    return `**${value}**`+(/[\p{L}\p{N}_]/u.test(following)?' ':'');
  })).join('');
}

/** Old saved HTML may already contain unparsed **labels** in ordinary text nodes. */
export function repairLiteralStrong(doc:Document){
  const walker=doc.createTreeWalker(doc.body,NodeFilter.SHOW_TEXT),nodes:Text[]=[];
  for(let n=walker.nextNode();n;n=walker.nextNode())if(n.textContent?.includes('**')&&!n.parentElement?.closest('script,style,pre,code,textarea'))nodes.push(n as Text);
  for(const node of nodes){
    const text=normalizeStrongMarkdown(node.data),matches=[...text.matchAll(/(?<![\\*])\*\*([^*\n]+?)\*\*(?!\*)/g)];if(!matches.length)continue;
    const fragment=doc.createDocumentFragment();let pos=0;
    for(const match of matches){fragment.append(doc.createTextNode(text.slice(pos,match.index)));const strong=doc.createElement('strong');strong.textContent=match[1];fragment.append(strong);pos=match.index!+match[0].length;}
    fragment.append(doc.createTextNode(text.slice(pos)));node.replaceWith(fragment);
  }
}
