/** Presentation-only changes shared by the report viewer, copy and HTML export. */
import { repairLiteralStrong } from './markdownPresentation';
export function reportDisplayTitle(blockId: string, vitalityType: string) {
  return `活力研判报告-${vitalityType}型（ID=${blockId}）`;
}

export function formatReportHtml(html: string, blockId: string, vitalityType: string) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  repairLiteralStrong(doc);
  // Reset saved reports too: readers expand supporting evidence when needed.
  doc.querySelectorAll('details[open]').forEach(section => section.removeAttribute('open'));
  const heading = doc.querySelector<HTMLElement>('.hero h1, .potential-report-cover h1, h1');
  const escapedId = blockId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const blockReference = new RegExp(
    `(?:街坊|地块)\\s*(?:ID\\s*[=：:]?\\s*)?${escapedId}(?!\\d)(?:号)?|` +
    `(?<!\\d)${escapedId}\\s*号(?:街坊|地块)|` +
    `\\bBlock(?:_ID)?\\s*[:=]?\\s*${escapedId}(?!\\d)|\\bID\\s*=\\s*${escapedId}(?!\\d)`,
    'gi',
  );
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (!parent || heading?.contains(node) || parent.closest('script,style,noscript')) continue;
    node.nodeValue = (node.nodeValue || '').replace(blockReference, '该地块');
  }
  if (heading) {
    const id = doc.createElement('span');
    id.className = 'report-block-id';
    id.textContent = `（ID=${blockId}）`;
    heading.replaceChildren(doc.createTextNode(`活力研判报告-${vitalityType}型`), id);
  }
  // Keep the evidence labels and original values, but render them as plain text.
  doc.querySelectorAll('.field-references a').forEach(link => link.replaceWith(...Array.from(link.childNodes)));
  doc.title = reportDisplayTitle(blockId, vitalityType);
  const style = doc.querySelector<HTMLStyleElement>('#report-presentation-style') || doc.createElement('style');
  style.id = 'report-presentation-style';
  style.textContent = '.report-block-id{color:#9aa4b3;font-weight:400}';
  if (!style.parentNode) doc.head.append(style);
  return '<!doctype html>\n' + doc.documentElement.outerHTML;
}
