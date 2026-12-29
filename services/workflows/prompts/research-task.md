Analyse {{name}} ({{symbol}}).
{{#market}}`{{symbol}}` is a MARKET code — a country/region to screen (US = United States, IN = India, …), not a ticker. Resolve it to the region up front and spend no turns probing tickers.
{{/market}}{{#group}}`{{symbol}}` is a taxonomy group key — resolve it with list_groups / list_constituents, not by treating it as a ticker.
{{/group}}{{#portfolio}}`{{symbol}}` is a PORTFOLIO id, not a ticker — review that book's holdings, allocation, performance and risk; there is no market price to look up for it.
{{/portfolio}}
