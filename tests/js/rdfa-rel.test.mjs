import assert from "node:assert/strict";
import { test } from "node:test";
import { rdfaSafeRel } from "../../src/lib/rdfaRel.mjs";

test("rdfaSafeRel moves schema.org rel tokens to property and keeps rel for the browser", () => {
  assert.equal(
    rdfaSafeRel('<a href="https://orcid.org/x" rel="sameAs me external">'),
    '<a property="sameAs" href="https://orcid.org/x" rel="sameAs me external">',
  );
});

test("rdfaSafeRel gives a link with only link types an empty property", () => {
  assert.equal(
    rdfaSafeRel('<a href="https://x.org/" rel="external">'),
    '<a property="" href="https://x.org/" rel="external">',
  );
});

test("rdfaSafeRel merges into an existing property instead of adding a second one", () => {
  assert.equal(
    rdfaSafeRel('<a property="url" href="https://w/" rel="sameAs external">'),
    '<a property="url sameAs" href="https://w/" rel="sameAs external">',
  );
});

test("rdfaSafeRel leaves links whose rel is only schema.org properties, and links without rel", () => {
  for (const tag of ['<a rel="sameAs" href="https://x/">', '<a href="/x">', '<a rel="license" href="https://cc/">']) {
    assert.equal(rdfaSafeRel(tag), tag);
  }
});
