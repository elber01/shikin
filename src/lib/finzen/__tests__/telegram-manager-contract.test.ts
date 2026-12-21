import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TelegramManager } from '@/components/finzen/telegram-manager';
import { translations } from '@/lib/finzen/i18n';

/**
 * Incremento C8 — contrato del `TelegramManager` en Ajustes (spec
 * `docs/specs/telegram-agent.md` §6.8/§7). Mismo patrón que los demás tests de
 * contrato del repo: **Node/SSR sin jsdom** — render estático del estado
 * inicial + contratos estáticos sobre el fuente (targets, tokens, i18n) —
 * más el test puro del estado en `src/lib/telegram/__tests__`.
 */

function readSource(path: string): string {
  return readFileSync(resolve(process.cwd(), path), 'utf8');
}

const MANAGER = 'src/components/finzen/telegram-manager.tsx';
const SETTINGS = 'src/components/finzen/settings-view.tsx';

const managerSource = readSource(MANAGER);

/** Extrae las claves i18n que el componente consume vía `t['…']`. */
function i18nKeysUsed(source: string): string[] {
  return [...source.matchAll(/\bt\['([^']+)'\]/g)].map((match) => match[1]);
}

describe('TelegramManager — SSR del estado inicial (Node, sin jsdom)', () => {
  it('renderiza la cabecera del accordion; el contenido va cerrado (sin datos falsos)', () => {
    // El accordion nace cerrado (igual que en Ajustes): Radix NO renderiza el
    // contenido — nada de CTA, código ni conexión inventada en el prerender.
    const html = renderToStaticMarkup(createElement(TelegramManager));

    expect(html).toContain(translations.es['settings.telegram']);
    expect(html).toContain(translations.es['settings.telegramSubtitle']);
    expect(html).toContain('data-slot="accordion-item"');
    expect(html).toContain('data-state="closed"');
    expect(html).not.toContain(translations.es['telegram.link.cta']);
    expect(html).not.toContain('t.me/');
    expect(html).not.toContain('data-slot="skeleton"');
  });

  it('sigue al locale del store (selector + diccionario único)', () => {
    // El snapshot de servidor de zustand es el estado INICIAL (comportamiento
    // de useSyncExternalStore), así que el «en» se verifica por contrato:
    // el componente consume `translations[locale]`, no un diccionario fijo.
    expect(managerSource).toContain('useFinZenStore((state) => state.locale)');
    expect(managerSource).toContain('translations[locale]');
    expect(managerSource).not.toContain('translations.es[');
    expect(managerSource).not.toContain("translations['es']");
  });
});

describe('TelegramManager — contratos estáticos del fuente', () => {
  it('carga honesta: Skeleton real + anuncio accesible, sin datos decorativos', () => {
    expect(managerSource).toContain('<Skeleton');
    expect(managerSource).toContain('aria-busy="true"');
    expect(managerSource).toContain("t['telegram.state.loading']");
    // Los cambios de estado se anuncian (spec §7 / criterio manual 7).
    expect(managerSource).toContain('aria-live="polite"');
  });

  it('GET con no-store manual; POST y DELETE aparecen exactamente una vez', () => {
    expect(managerSource).toContain("fetch('/api/telegram/connection', { cache: 'no-store' })");
    expect(managerSource.match(/method: 'POST'/g)).toHaveLength(1);
    expect(managerSource.match(/method: 'DELETE'/g)).toHaveLength(1);
  });

  it('el código crudo solo entra por la respuesta del POST (se ve UNA vez, §3.2)', () => {
    // El parser del wire del código se usa SOLO en el camino del POST; el GET
    // jamás lo porta y no existe ninguna otra fuente de `linkCode`.
    expect(managerSource.match(/parseTelegramLinkCodeResponse\(/g)).toHaveLength(1);
    expect(managerSource.match(/setLinkCode\(/g)).toHaveLength(2); // set + clear en done
    // La única asignación del código ocurre tras `method: 'POST'`.
    const postIndex = managerSource.indexOf("method: 'POST'");
    const setIndex = managerSource.indexOf('setLinkCode(');
    expect(setIndex).toBeGreaterThan(postIndex);
  });

  it('revocación con confirmación y re-consulta del estado real', () => {
    expect(managerSource).toContain('<ConfirmDelete');
    expect(managerSource).toContain('pending={revoking}');
    expect(managerSource).toContain("t['telegram.revoke.confirmTitle']");
    expect(managerSource).toContain("t['telegram.revoke.confirmBody']");
    // Éxito y fallo re-consultan (el 404 idempotente deja la misma verdad).
    expect(managerSource).toContain('await refreshConnection()');
  });

  it('deep link solo si existe, con rel noopener', () => {
    expect(managerSource).toContain('{linkCode.deepLink && (');
    expect(managerSource).toContain('rel="noopener noreferrer"');
    expect(managerSource).toContain('target="_blank"');
  });

  it('countdown con intervalo limpiado (sin fugas ni ticks huérfanos)', () => {
    expect(managerSource).toContain('clearInterval');
    expect(managerSource).toContain('tabular-nums');
  });

  it('todos los botones cumplen target ≥ 44 px (h-11 min-h-11)', () => {
    const buttonCount = (managerSource.match(/<Button\b/g) ?? []).length;
    expect(buttonCount).toBeGreaterThanOrEqual(4);
    // Cada `<Button` lleva su className con el target (los atributos multi-línea
    // hacen frágil el emparejamiento uno a uno; el conteo lo cierra).
    const targetCount = (managerSource.match(/h-11 min-h-11/g) ?? []).length;
    expect(targetCount).toBeGreaterThanOrEqual(buttonCount);
    // Y el anchor del deep link (asChild) hereda el mismo target.
    expect(managerSource).toContain('asChild');
  });

  it('solo tokens semánticos — sin colores crudos', () => {
    expect(managerSource).not.toMatch(/\b(bg-white|text-white|bg-black|text-black)\b/);
    expect(managerSource).not.toMatch(/text-gray-|bg-gray-|text-slate-|bg-slate-/);
    expect(managerSource).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it('no toca las primitivas: importa de ui/ sin editarlas', () => {
    expect(managerSource).toContain("'use client'");
    for (const primitive of ['@/components/ui/card', '@/components/ui/button', '@/components/ui/accordion', '@/components/ui/skeleton']) {
      expect(managerSource).toContain(primitive);
    }
  });

  it('errores por código i18n — nunca el mensaje crudo del servidor', () => {
    expect(managerSource).toContain('telegramErrorI18nKey(');
    expect(managerSource).toContain('role="alert"');
    expect(managerSource).toContain('role="status"');
    // No hay interpolación de `message` del servidor en la UI.
    expect(managerSource).not.toMatch(/\.message/);
  });
});

describe('TelegramManager — contrato i18n de las claves que consume', () => {
  it('todas las claves t[...] existen en es y en con texto no vacío', () => {
    const keys = i18nKeysUsed(managerSource);
    expect(keys.length).toBeGreaterThanOrEqual(30);
    for (const key of keys) {
      expect(translations.es, `clave ausente en es: ${key}`).toHaveProperty(key);
      expect(translations.en, `clave ausente en en: ${key}`).toHaveProperty(key);
      expect(String(translations.es[key as keyof typeof translations.es]).trim().length).toBeGreaterThan(0);
      expect(String(translations.en[key as keyof typeof translations.en]).trim().length).toBeGreaterThan(0);
    }
    // Las claves de a11y obligatorias de la spec §7 están entre las consumidas.
    for (const key of ['telegram.link.aria', 'telegram.revoke.aria', 'telegram.copy.aria']) {
      expect(keys).toContain(key);
    }
  });

  it('los aria-label de la spec están cableados a botones reales', () => {
    expect(managerSource).toContain("aria-label={t['telegram.link.aria']}");
    expect(managerSource).toContain("aria-label={t['telegram.revoke.aria']}");
    expect(managerSource).toContain("label={t['telegram.copy.aria']}"); // IconButton
  });
});

describe('Ajustes monta el manager sin romper los grupos del Incremento A', () => {
  it('settings-view monta TelegramManager y conserva ApiKeyManager', () => {
    const source = readSource(SETTINGS);
    expect(source).toContain('<TelegramManager />');
    expect(source).toContain('<ApiKeyManager />');
    expect(source).toContain("from '@/components/finzen/telegram-manager'");
  });

  it('el manager es autocontenido (Card + Accordion propio), settings-view sigue delgado', () => {
    expect(managerSource).toContain('<Accordion');
    expect(managerSource).toContain('<Card');
  });
});
