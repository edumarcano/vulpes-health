# Vulpes

I archived Vulpes on Dec 6, 2026. I built it as a standalone app with an assistant meant to track my health data and guide me from it. Calculations stayed deterministic and inspectable, goal changes required my approval, and the assistant explained results without fabricating numbers.

## Why I stopped

The app stopped being worth maintaining because general AI agents caught up to most of what I wanted Vulpes to do. Keeping a separate application and chat surface for the remaining gap did not make sense.

I started questioning this direction on Nov 14, 2026, because apps increasingly looked like connectors for AI agents rather than standalone destinations, though I kept going briefly. An initial version had already shipped and been validated with my real data, and on Nov 15, 2026 I merged CSV imports and sharing for exports from my scale app.

Across Nov 17-18, 2026, I stacked work for the remaining planned features into pull requests. By Dec 6, 2026, nothing had merged to `main` since Nov 15, 23 pull requests were open and unfinished, the backend had paused on Nov 24 for inactivity, and the docs had grown bloated. Those pull requests are only the unfinished state I closed out, not why I stopped.

## What worked and what I took from it

The initial version worked on real data, and the parts with lasting value are access to my full RENPHO scale data that agents could not see, deterministic calculations kept separate from the language model, and goals that require explicit approval. That belongs in a tool an agent can call, not a standalone app.

Before building another standalone app, I should check how much a general agent already handles and build only the missing access or tool layer rather than a competing surface. I kept the branches so I can return to this as an agent tool.
