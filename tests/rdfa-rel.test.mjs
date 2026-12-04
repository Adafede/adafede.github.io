import assert from "node:assert/strict";
import { test } from "node:test";
import { rdfaSafeRel } from "../src/lib/rdfaRel.mjs";

test("rdfaSafeRel moves schema.org rel tokens to property and keeps rel for the browser", () => {
  assert.equal(
    rdfaSafeRel('<a href="https://orcid.org/x" rel="sameAs noopener noreferrer">'),
    '<a property="sameAs" href="https://orcid.org/x" rel="sameAs noopener noreferrer">',
  );
});

test("rdfaSafeRel gives a link with only link types an empty property", () => {
  assert.equal(
    rdfaSafeRel('<a href="https://x.org/" rel="noopener noreferrer" target="_blank">'),
    '<a property="" href="https://x.org/" rel="noopener noreferrer" target="_blank">',
  );
});

test("rdfaSafeRel merges into an existing property instead of adding a second one", () => {
  assert.equal(
    rdfaSafeRel('<a property="url" href="https://w/" rel="sameAs noopener">'),
    '<a property="url sameAs" href="https://w/" rel="sameAs noopener">',
  );
});

test("rdfaSafeRel leaves links whose rel is only schema.org properties, and links without rel", () => {
  for (const tag of ['<a rel="sameAs" href="https://x/">', '<a href="/x">', '<a rel="license" href="https://cc/">']) {
    assert.equal(rdfaSafeRel(tag), tag);
  }
});
