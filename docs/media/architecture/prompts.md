# Diagram generation prompts

Generated with the built-in ImageGen tool.

## System overview

```text
Use case: infographic-diagram
Asset type: system architecture diagram for workflow-product documentation.
Primary request: Draw the current dsh workflow system as a tiered architecture with a main top-down handoff. Landscape, large precise type, white background, restrained navy and teal, crisp box boundaries and arrowheads, no logos or illustrations.
Title, verbatim: "Workflow system overview".
Main spine, five boxes top to bottom with one downward arrow between adjacent boxes only. Exact labels: "Operator", "dsh Web authoring (workflow-author)", "Draft YAML in shared workspace", "Operator review and acceptance", "Workflow runner (workflow-runner)". Under the runner as a simple second line inside that last box only: "Resolve template YAML, then run resolved YAML".
Side branch: Level with and to the right of the dsh Web authoring box, draw a single box titled "Model providers" containing two peer rows "Amazon Bedrock · Claude Sonnet" and "OpenAI". Draw one horizontal arrow from dsh Web authoring to Model providers. Leave the providers disconnected from every other tier.
Constraints: preserve the exact graph and label text. Approval is a separate human step. No duplicate nodes, extra arrows, decorative captions or small print. A clean professional architecture diagram, readable without zoom.
```

## Runner detail

```text
Use case: infographic-diagram
Asset type: lower-level workflow execution architecture diagram for technical documentation.
Primary request: Draw the runner's architecture, with clear top-down hierarchy and a storage side branch. Landscape, generous white margins, type with strong contrast, a flat and restrained navy and teal technical style, no branding.
Title, verbatim: "Inside the workflow runner".
Central stack of exactly four boxes, top to bottom: "Resolved workflow YAML", "Workflow core", "Cordis event adapter", "Executor plugin". Draw one downward arrow for each adjacent pair. Label only the middle arrow "Dispatch operation". Label the lowest arrow "Exact executor ID and version".
To the right of "Workflow core", put one box "SQLite run store", with a single horizontal double-headed arrow between core and store. Keep it detached from the Cordis and executor boxes.
Left of the entire stack, in a separate clearly labeled inset called "Example run", show three small boxes with simple downward arrows: "text.sample" then "Commit output" then "text.report". No arrows between the inset and the central stack.
Constraints: preserve label spelling and the exact connections. Avoid extra arrows or words. Use ample space so labels are not clipped.
```
