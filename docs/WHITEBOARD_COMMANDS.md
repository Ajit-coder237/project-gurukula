# Gurukula whiteboard command contract

The tutor does not execute generated JavaScript or HTML. It returns a versioned JSON command; the web client validates that command and translates it into native tldraw shapes through the Editor API.

## Contract

Every persisted event has an event ID, a command type, a JSON payload, an order index, and a creation timestamp. Version 1 commands use the following types:

| Type               | Payload                                                                           |
| ------------------ | --------------------------------------------------------------------------------- |
| `write_text`       | `{ text, x?, y?, color?, size?, width? }`                                         |
| `show_formula`     | `{ formula, x?, y?, color? }`                                                     |
| `draw_box`         | `{ x, y, w, h, label?, shape?, color?, fill? }`                                   |
| `draw_arrow`       | `{ from: { x, y }, to: { x, y }, label?, color? }`                                |
| `draw_graph_axes`  | `{ x, y, width, height, xLabel?, yLabel?, color? }`                               |
| `plot_points`      | `{ points: [{ x, y, label? }], color? }`                                          |
| `connect_concepts` | `{ nodes: [{ id, label, x, y, w?, h? }], edges: [{ from, to, label? }], color? }` |
| `highlight_region` | `{ x, y, w, h, label? }`                                                          |
| `clear_region`     | `{ region?: { x, y, w, h } }`                                                     |

The contract is validated at the tutor boundary and again when API events are written or replayed. It bounds text lengths, coordinates, dimensions, point/node/edge counts, and color/style values. Unknown keys and malformed payloads are rejected. Invalid persisted events are skipped with a warning so one old event cannot stop the rest of a lesson from loading.

## Execution and replay

- The browser uses tldraw's built-in text, geo, and arrow shapes; no model-authored executable code is run.
- Every shape created by the tutor is tagged in shape metadata with its whiteboard event ID and shape index.
- Replaying the same event does not duplicate its already-present shapes. If only part of a multi-shape command exists, missing shapes are restored.
- Events are loaded only after the signed-in user is verified as the lesson owner.
- The event API returns creation order; callers must preserve that order because order indices restart for each tutor response.
- `clear_region` only deletes shapes carrying Gurukula's tutor-generated metadata. Student-created shapes are never targeted by that command.

## Coordinate conventions

Coordinates are absolute canvas pixels. The tutor prompt recommends keeping teaching content in approximately x=80..1000 and y=60..650. For graph axes, `x,y` identifies the top-left of the graph area; the x-axis runs along the bottom edge and the y-axis runs up the left edge. `plot_points` uses the same absolute canvas coordinate system.

## Deliberate limitations

Version 1 produces static, editable canvas objects. It does not yet provide animated strokes, server-side canvas snapshots, multi-user real-time synchronization, or a full mathematical plotting engine. Those should be added as separate capabilities with their own validated contracts and acceptance tests rather than widening this initial command set without bounds.
