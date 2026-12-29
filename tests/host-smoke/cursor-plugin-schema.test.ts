import fs from 'node:fs';
import path from 'node:path';
import { Ajv, type ErrorObject } from 'ajv';
import addFormats from 'ajv-formats';
import { describe, expect, it } from 'vitest';

/**
 * Cursor's Import Marketplace rejects catalogs and plugin manifests that fail its official
 * JSON Schemas (`additionalProperties: false`). The schemas are vendored under
 * `schemas/cursor/` so CI does not depend on GitHub. Claude Code's `.claude-plugin`
 * manifests use a different schema and are not checked here.
 */
const ROOT = path.resolve(__dirname, '../..');

function readJson(relativePath: string): unknown {
  return JSON.parse(fs.readFileSync(path.join(ROOT, relativePath), 'utf8'));
}

function formatErrors(errors: ErrorObject[] | null | undefined): string {
  return (errors ?? [])
    .map((error) => `${error.instancePath || '/'} ${error.message ?? 'invalid'}`.trim())
    .join('\n');
}

const ajv = new Ajv({ allErrors: true, strict: false });
addFormats(ajv);

const marketplaceSchema = readJson('schemas/cursor/marketplace.schema.json') as object;
const pluginSchema = readJson('schemas/cursor/plugin.schema.json') as object;
const validateMarketplace = ajv.compile(marketplaceSchema);
const validatePlugin = ajv.compile(pluginSchema);

describe('Cursor plugin schemas', () => {
  it('validates .cursor-plugin/marketplace.json against the official marketplace schema', () => {
    const catalog = readJson('.cursor-plugin/marketplace.json');
    const ok = validateMarketplace(catalog);
    expect(ok, formatErrors(validateMarketplace.errors)).toBe(true);
  });

  it.each([
    'plugins/automem/.cursor-plugin/plugin.json',
    'plugins/automem-remote/.cursor-plugin/plugin.json',
  ])('validates %s against the official plugin schema', (file) => {
    const manifest = readJson(file);
    const ok = validatePlugin(manifest);
    expect(ok, formatErrors(validatePlugin.errors)).toBe(true);
  });
});
