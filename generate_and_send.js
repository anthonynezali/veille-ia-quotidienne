#!/usr/bin/env node
/**
 * 🤖 Veille IA Quotidienne
 * Script principal — Récupère les actus IA, génère la newsletter et l'envoie par email
 * Variables requises : ANTHROPIC_API_KEY, RESEND_API_KEY, TO_EMAIL
 */

const https = require('https');
const http  = require('http');

// ─────────────────────────────────────────
// CONFIG
// ─────────────────────────────────────────
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;
const RESEND_API_KEY    = process.env.RESEND_API_KEY;
const TO_EMAIL          = process.env.TO_EMAIL || 'anthony.nezali@gmail.com';

if (!ANTHROPIC_API_KEY) { console.error('❌ ANTHROPIC_API_KEY manquant'); process.exit(1); }
if (!RESEND_API_KEY)    { console.error('❌ RESEND_API_KEY manquant');    process.exit(1); }

// Flux RSS des sources IA les plus fiables
const RSS_FEEDS = [
  { url: 'https://techcrunch.com/category/artificial-intelligence/feed/', name: 'TechCrunch AI' },
  { url: 'https://www.theverge.com/rss/ai-artificial-intelligence/index.xml', name: 'The Verge AI' },
  { url: 'https://venturebeat.com/ai/feed/', name: 'VentureBeat AI' },
  { url: 'https://hnrss.org/newest?q=ChatGPT+OR+Claude+OR+Gemini+OR+LLM&points=30', name: 'Hacker News AI' },
  { url: 'https://www.wired.com/feed/category/artificial-intelligence/latest/rss', name: 'Wired AI' },
];

// ─────────────────────────────────────────
// UTILITAIRES
// ─────────────────────────────────────────

/** Fetch HTTP/HTTPS avec gestion des redirections */
function fetchUrl(url, depth = 0) {
  if (depth > 3) return Promise.reject(new Error('Trop de redirections'));
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https') ? https : http;
    lib.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; VeilleIA/1.0)',
        'Accept': 'application/rss+xml, application/xml, text/xml, */*'
      },
      timeout: 10000
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        const redirect = res.headers.location.startsWith('http')
          ? res.headers.location
          : new URL(res.headers.location, url).href;
        return fetchUrl(redirect, depth + 1).then(resolve).catch(reject);
      }
      if (res.statusCode !== 200) {
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve(data));
      res.on('error', reject);
    }).on('error', reject).on('timeout', () => reject(new Error('Timeout')));
  });
}

/** Extrait la valeur d'une balise XML */
function extractTag(xml, tag) {
  const cdata = new RegExp(`<${tag}><!\\[CDATA\\[([\\s\\S]*?)\\]\\]><\\/${tag}>`).exec(xml);
  if (cdata) return cdata[1].trim();
  const plain = new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`).exec(xml);
  return plain ? plain[1].replace(/<[^>]+>/g, '').trim() : '';
}

/** Parse un flux RSS et retourne les articles récents (48h) */
function parseRSS(xml, sourceName) {
  const items = [];
  const cutoff = new Date();
  cutoff.setHours(cutoff.getHours() - 48);

  const itemBlocks = xml.match(/<item>([\s\S]*?)<\/item>/g) || [];

  for (const block of itemBlocks.slice(0, 15)) {
    const title   = extractTag(block, 'title');
    const link    = extractTag(block, 'link') || (/<link>(.*?)<\/link>/.exec(block) || [])[1] || '';
    const desc    = extractTag(block, 'description');
    const pubDate = extractTag(block, 'pubDate');

    if (!title || !link) continue;

    const articleDate = pubDate ? new Date(pubDate) : new Date();
    if (articleDate >= cutoff) {
      items.push({
        title: title.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').slice(0, 150),
        link:  link.trim(),
        description: desc.replace(/&[^;]+;/g, ' ').replace(/<[^>]+>/g, '').trim().slice(0, 300),
        source: sourceName,
        date:   articleDate
      });
    }
  }
  return items;
}

// ─────────────────────────────────────────
// API ANTHROPIC
// ─────────────────────────────────────────
function callClaude(prompt) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({
      model: 'claude-opus-4-5',
      max_tokens: 4096,
      messages: [{ role: 'user', content: prompt }]
    });

    const req = https.request({
      hostname: 'api.anthropic.com',
      path: '/v1/messages',
      method: 'POST',
      headers: {
        'x-api-key': ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body)
      }
    }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          if (parsed.error) return reject(new Error(parsed.error.message));
          resolve(parsed.content[0].text);
        } catch (e) {
          reject(new Error('Erreur parsing réponse Claude: ' + data.slice(0, 200)));
        }
      });
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

// ─────────────────────────────────────────
// API RESEND
// ─────────────────────────────────────────
function sendEmail(html, subject) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({
      from: 'Veille IA <onboarding@resend.dev>',
      to: [TO_EMAIL],
      subject,
      html
    });

    const req = https.request({
      hostname: 'api.resend.com',
      path: '/emails',
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${RESEND_API_KEY}`,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body)
      }
    }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        const result = JSON.parse(data);
        if (res.statusCode === 200) resolve(result);
        else reject(new Error(`Resend error ${res.statusCode}: ${data}`));
      });
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

// ─────────────────────────────────────────
// MAIN
// ─────────────────────────────────────────
async function main() {
  console.log('🚀 Démarrage Veille IA Quotidienne...\n');

  // 1. Récupération des flux RSS
  const allArticles = [];
  for (const feed of RSS_FEEDS) {
    try {
      console.log(`📡 Récupération: ${feed.name}`);
      const xml      = await fetchUrl(feed.url);
      const articles = parseRSS(xml, feed.name);
      allArticles.push(...articles);
      console.log(`   ✅ ${articles.length} articles récents (48h)`);
    } catch (e) {
      console.warn(`   ⚠️  ${feed.name} inaccessible: ${e.message}`);
    }
  }

  // Trier par date décroissante, dédoublonner par titre
  allArticles.sort((a, b) => b.date - a.date);
  const seen    = new Set();
  const articles = allArticles.filter(a => {
    const key = a.title.slice(0, 60).toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  console.log(`\n📰 ${articles.length} articles uniques à traiter`);

  // 2. Génération HTML avec Claude
  const today = new Date().toLocaleDateString('fr-FR', {
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric'
  });
  const todayCapitalized = today.charAt(0).toUpperCase() + today.slice(1);

  const articlesText = articles.slice(0, 20)
    .map(a => `SOURCE: ${a.source} | TITRE: ${a.title} | RÉSUMÉ: ${a.description} | LIEN: ${a.link}`)
    .join('\n\n');

  const prompt = `Tu es un expert en intelligence artificielle, auteur d'une newsletter quotidienne destinée à des professionnels francophones non-experts. Ton ton est simple, clair, accessible.

ARTICLES RÉCENTS RÉCUPÉRÉS DEPUIS LES FLUX RSS:
${articlesText || '(Aucun article récent — utilise tes connaissances des dernières semaines sur Claude, ChatGPT, Gemini, Mistral, Grok)'}

DATE AUJOURD'HUI: ${todayCapitalized}

MISSION: Génère une newsletter HTML complète et autonome sur les actualités IA du jour.

STRUCTURE OBLIGATOIRE:
1. Header avec dégradé sombre, titre "🤖 Veille IA Quotidienne", date du jour
2. TABLEAU 1 — "📰 Actualités du jour" (5 à 7 actualités max, les plus importantes)
   Colonnes: Modèle/IA | Source (lien cliquable) | Nouveauté & Explication (titre gras + 2-3 lignes simples) | Catégorie
   Catégories possibles (tags colorés): Modèle | Produit | Business | Open Source | Agents
3. TABLEAU 2 — "💡 Astuces pratiques" (3 à 4 astuces)
   Colonnes: icône | Astuce (nom) | Comment faire (explication concrète pour un non-expert)
4. Footer sobre

RÈGLES DESIGN:
- CSS dans <style> dans le <head>
- Compatible email: utilise des <table> pour la mise en page (pas de CSS Grid/Flexbox)
- Fond sombre (#0f1117) avec texte clair
- Tags colorés pour les catégories et les noms de modèles
- Max-width 680px, centré
- Liens en bleu clair (#60a5fa)

RÈGLES CONTENU:
- 100% en français
- Explications simples (vulgarisation), jamais de jargon sans explication
- Résumés concis (2-3 phrases max par actu)
- Les astuces doivent être pratiques et actionnables immédiatement
- Si peu d'articles récents, complète avec des actus pertinentes récentes que tu connais

RETOURNE UNIQUEMENT LE HTML COMPLET (de <!DOCTYPE html> à </html>), sans backticks, sans commentaires avant ou après.`;

  console.log('\n🤖 Génération avec Claude...');
  let newsletterHtml = await callClaude(prompt);

  // Nettoyer si Claude a ajouté des backticks malgré l'instruction
  newsletterHtml = newsletterHtml
    .replace(/^```html?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();

  console.log(`✅ HTML généré (${Math.round(newsletterHtml.length / 1024)} Ko)`);

  // 3. Envoi email
  const subject = `🤖 Veille IA — ${todayCapitalized}`;
  console.log(`\n📧 Envoi à ${TO_EMAIL}...`);
  const result = await sendEmail(newsletterHtml, subject);
  console.log(`✅ Newsletter envoyée ! ID: ${result.id}`);
  console.log('\n🎉 Terminé avec succès !');
}

main().catch(err => {
  console.error('\n❌ Erreur fatale:', err.message);
  process.exit(1);
});
