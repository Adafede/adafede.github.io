local prefixes = {
  wd      = "http://www.wikidata.org/entity/",
  wdt     = "http://www.wikidata.org/prop/direct/",
  wdtn    = "http://www.wikidata.org/prop/direct-normalized/",
  wdno    = "http://www.wikidata.org/prop/novalue/",
  wds     = "http://www.wikidata.org/entity/statement/",
  p       = "http://www.wikidata.org/prop/",
  ps      = "http://www.wikidata.org/prop/statement/",
  pq      = "http://www.wikidata.org/prop/qualifier/",
  schema  = "https://schema.org/",
  rdfs    = "http://www.w3.org/2000/01/rdf-schema#",
  rdf     = "http://www.w3.org/1999/02/22-rdf-syntax-ns#",
  dcterms = "http://purl.org/dc/terms/",
  dc      = "http://purl.org/dc/elements/1.1/",
  foaf    = "http://xmlns.com/foaf/0.1/",
  skos    = "http://www.w3.org/2004/02/skos/core#",
  owl     = "http://www.w3.org/2002/07/owl#",
  bibo    = "http://purl.org/ontology/bibo/",
  dbo     = "http://dbpedia.org/ontology/",
  dbr     = "http://dbpedia.org/resource/",
  cc      = "http://creativecommons.org/ns#",
  cito    = "http://purl.org/spar/cito/",
  orcid   = "https://orcid.org/",
  ror     = "https://ror.org/",
  viaf    = "http://viaf.org/viaf/",
  xsd     = "http://www.w3.org/2001/XMLSchema#",
  article = "http://ogp.me/ns/article#",
}

local rdfa_attrs = {
  about = true,
  resource = true,
  property = true,
  rel = true,
  rev = true,
  typeof = true,
  datatype = true,
}

local function expand_token(token)
  local p, rest = token:match("^(%w+):(.*)$")
  if p and prefixes[p] then
    return prefixes[p] .. rest
  end
  return token
end

local function expand(value)
  if type(value) ~= "string" then
    return value
  end
  return (value:gsub("%S+", expand_token))
end

local function expand_element(el)
  for k, v in pairs(el.attributes) do
    if rdfa_attrs[k] then
      el.attributes[k] = expand(v)
    end
  end
  return el
end

Span = expand_element
Link = expand_element
Div  = expand_element
