-- Copyright © 2021 Albert Krewinkel
--
-- This library is free software; you can redistribute it and/or modify it
-- under the terms of the MIT license. See LICENSE for details.

local List = require 'pandoc.List'
local pandoc = require 'pandoc'
local utils = require 'pandoc.utils'
local citation_properties

local function meta_citation_properties (meta)
  citation_properties = meta.citation_properties
end

local function cito_properties(cite_id)
  if not citation_properties then return {} end
  local props = citation_properties[cite_id]
  if not props then return {} end

  -- remove duplicates by stringified property name
  local deduplicated_props = List()
  local seen = {}
  for _, prop in ipairs(props) do
    local key = utils.stringify(prop)
    if not seen[key] then
      deduplicated_props:insert(key)
      seen[key] = true
    end
  end

  return deduplicated_props:map(
    function (x)
      return pandoc.Strong{
        pandoc.Space(),
        pandoc.Str '[cito:',
        pandoc.Str(x),
        pandoc.Str ']'
      }
    end
  )
end

local function add_cito (div)
  local cite_id = div.identifier:match 'ref%-(.*)'
  if cite_id and div.classes:includes 'csl-entry' then
    return pandoc.walk_block(
      div,
      {
        Span = function (span)
          if span.classes:includes 'csl-right-inline' then
            span.content:extend(cito_properties(cite_id))
            return span
          end
        end
      }
    )
  end
end

return {
  {Meta = meta_citation_properties},
  {Div = add_cito},
}
