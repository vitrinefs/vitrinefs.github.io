// Núcleo compartilhado: Firebase + utilidades (PIX, moeda, imagem, status de entrega).
import { firebaseConfig } from './firebase-config.js';

const V = '10.12.2';
export let fb = null;

export async function initFirebase() {
  if (!firebaseConfig) return null;
  if (fb) return fb;
  const app = await import(`https://www.gstatic.com/firebasejs/${V}/firebase-app.js`);
  const auth = await import(`https://www.gstatic.com/firebasejs/${V}/firebase-auth.js`);
  const fs = await import(`https://www.gstatic.com/firebasejs/${V}/firebase-firestore.js`);
  const a = app.initializeApp(firebaseConfig);
  fb = { auth: auth.getAuth(a), db: fs.getFirestore(a), A: auth, F: fs };
  return fb;
}

// ---------- utilidades ----------
export const brl = c => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const reais2cent = t => { const v = Math.round(parseFloat(String(t).replace(/\./g, '').replace(',', '.')) * 100); return isNaN(v) ? null : v; };

// PIX BR Code (padrão BACEN)
const emv = (id, v) => id + String(v.length).padStart(2, '0') + v;
function crc16(s) {
  let crc = 0xFFFF;
  for (const b of new TextEncoder().encode(s)) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xFFFF : (crc << 1) & 0xFFFF;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}
const ascii = (t, n) => (String(t).normalize('NFKD').replace(/[^\x20-\x7E]/g, '').replace(/[^A-Za-z0-9 ]/g, '').trim().slice(0, n) || 'LOJA');
export function pixPayload(chave, nome, cidade, centavos, txid) {
  const c = emv('00', '01') + emv('26', emv('00', 'br.gov.bcb.pix') + emv('01', chave)) + emv('52', '0000') + emv('53', '986')
    + emv('54', (centavos / 100).toFixed(2)) + emv('58', 'BR') + emv('59', ascii(nome, 25)) + emv('60', ascii(cidade, 15))
    + emv('62', emv('05', String(txid).replace(/[^A-Za-z0-9]/g, '').slice(0, 25) || '***')) + '6304';
  return c + crc16(c);
}

// Reduz imagem no navegador e devolve data URL JPEG (cabe no Firestore, sem Storage pago)
export function comprimir(file, lado = 900, q = 0.78) {
  return new Promise((ok, erro) => {
    const r = new FileReader();
    r.onerror = erro;
    r.onload = () => {
      const im = new Image();
      im.onerror = erro;
      im.onload = () => {
        const k = Math.min(1, lado / Math.max(im.width, im.height));
        const cv = document.createElement('canvas');
        cv.width = Math.round(im.width * k); cv.height = Math.round(im.height * k);
        cv.getContext('2d').drawImage(im, 0, 0, cv.width, cv.height);
        let url = cv.toDataURL('image/jpeg', q);
        while (url.length > 700000 && q > 0.35) { q -= 0.1; url = cv.toDataURL('image/jpeg', q); }
        ok(url);
      };
      im.src = r.result;
    };
    r.readAsDataURL(file);
  });
}

// Status de entrega: com Firebase usa o interruptor real da loja; sem, cai no horário do produtos.json
const DIAS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sab'];
function agoraLocal(fuso) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: fuso, weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
  const p = Object.fromEntries(f.formatToParts(new Date()).map(x => [x.type, x.value]));
  return { dia: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday), min: (+p.hour % 24) * 60 + (+p.minute) };
}
const toMin = hm => { const [h, m] = hm.split(':').map(Number); return h * 60 + m; };
export function statusPorHorario(e = {}) {
  const tempo = e.tempo_min || 30;
  const on = { on: true, txt: `Entregador online · ~${tempo} min`, curto: `Entrega agora · ~${tempo} min` };
  if (e.forcar === true) return on;
  const { dia, min } = agoraLocal(e.fuso || 'America/Campo_Grande');
  const faixas = d => (e.horarios?.[DIAS[d]] || []).map(f => f.split('-').map(toMin)).map(([a, b]) => [a, b === 0 ? 1440 : b]);
  if (e.forcar !== false && faixas(dia).some(([a, b]) => min >= a && min < b)) return on;
  for (let k = 0; k < 8; k++) {
    const d = (dia + k) % 7;
    const prox = faixas(d).map(([a]) => a).filter(a => k > 0 || a > min).sort((x, y) => x - y)[0];
    if (prox !== undefined) {
      const hh = String(Math.floor(prox / 60)).padStart(2, '0') + ':' + String(prox % 60).padStart(2, '0');
      const quando = k === 0 ? `hoje às ${hh}` : k === 1 ? `amanhã às ${hh}` : `${DIAS[d]} às ${hh}`;
      return { on: false, txt: `Sem entregador agora · volta ${quando}`, curto: `Entrega ${quando}`, quando };
    }
  }
  return { on: false, txt: 'Entregas pausadas', curto: 'Entregas pausadas', quando: 'em breve' };
}
export function statusDaLoja(loja, tempoPadrao = 30) {
  const t = loja?.tempo_min || tempoPadrao;
  if (!loja?.aberta) return { on: false, txt: 'Loja fechada agora', curto: 'Loja fechada agora', quando: 'quando a loja abrir' };
  if (!loja?.entregador_online) return { on: false, txt: 'Sem entregador agora', curto: 'Aguardando entregador', quando: 'assim que o entregador ficar online' };
  return { on: true, txt: `Entregador online · ~${t} min`, curto: `Entrega agora · ~${t} min` };
}

export const STATUS = {
  novo: 'Aguardando a loja aceitar', aceito: 'Aceito · aguardando PIX', comprovante: 'Comprovante enviado',
  pago: 'Pago · preparando', saiu: 'Saiu pra entrega', entregue: 'Entregue', recusado: 'Recusado pela loja', cancelado: 'Cancelado'
};
