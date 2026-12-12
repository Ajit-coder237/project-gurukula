import { z } from "zod";
import type { Editor } from "@tldraw/tldraw";

const coordinate = z.number().finite().min(-10_000).max(10_000);
const dimension = z.number().finite().min(16).max(1_200);
const color = z.enum([
  "black",
  "grey",
  "light-violet",
  "violet",
  "blue",
  "light-blue",
  "yellow",
  "orange",
  "green",
  "light-green",
  "light-red",
  "red",
]);
const point = z.object({ x: coordinate, y: coordinate }).strict();
const commandOptions = {
  version: z.literal(1).optional(),
  delayMs: z.number().int().min(0).max(5_000).optional(),
};

const writeText = z
  .object({
    type: z.literal("write_text"),
    ...commandOptions,
    payload: z
      .object({
        text: z.string().trim().min(1).max(600),
        x: coordinate.optional(),
        y: coordinate.optional(),
        color: color.optional(),
        size: z.enum(["s", "m", "l", "xl"]).optional(),
        width: dimension.optional(),
      })
      .strict(),
  })
  .strict();

const showFormula = z
  .object({
    type: z.literal("show_formula"),
    ...commandOptions,
    payload: z
      .object({
        formula: z.string().trim().min(1).max(400),
        x: coordinate.optional(),
        y: coordinate.optional(),
        color: color.optional(),
      })
      .strict(),
  })
  .strict();

const drawBox = z
  .object({
    type: z.literal("draw_box"),
    ...commandOptions,
    payload: z
      .object({
        x: coordinate,
        y: coordinate,
        w: dimension,
        h: dimension,
        label: z.string().trim().max(160).optional(),
        shape: z
          .enum(["rectangle", "ellipse", "diamond", "triangle"])
          .optional(),
        color: color.optional(),
        fill: z.enum(["none", "semi", "solid", "pattern"]).optional(),
      })
      .strict(),
  })
  .strict();

const drawArrow = z
  .object({
    type: z.literal("draw_arrow"),
    ...commandOptions,
    payload: z
      .object({
        from: point,
        to: point,
        label: z.string().trim().max(120).optional(),
        color: color.optional(),
      })
      .strict()
      .refine(({ from, to }) => from.x !== to.x || from.y !== to.y, {
        message: "Arrow endpoints must be different",
      }),
  })
  .strict();

const drawGraphAxes = z
  .object({
    type: z.literal("draw_graph_axes"),
    ...commandOptions,
    payload: z
      .object({
        x: coordinate,
        y: coordinate,
        width: dimension,
        height: dimension,
        xLabel: z.string().trim().max(60).optional(),
        yLabel: z.string().trim().max(60).optional(),
        color: color.optional(),
      })
      .strict(),
  })
  .strict();

const plotPoints = z
  .object({
    type: z.literal("plot_points"),
    ...commandOptions,
    payload: z
      .object({
        points: z
          .array(
            point
              .extend({ label: z.string().trim().max(80).optional() })
              .strict(),
          )
          .min(1)
          .max(20),
        color: color.optional(),
      })
      .strict(),
  })
  .strict();

const connectConcepts = z
  .object({
    type: z.literal("connect_concepts"),
    ...commandOptions,
    payload: z
      .object({
        nodes: z
          .array(
            z
              .object({
                id: z.string().trim().min(1).max(40),
                label: z.string().trim().min(1).max(100),
                x: coordinate,
                y: coordinate,
                w: dimension.optional(),
                h: dimension.optional(),
              })
              .strict(),
          )
          .min(2)
          .max(8),
        edges: z
          .array(
            z
              .object({
                from: z.string().trim().min(1).max(40),
                to: z.string().trim().min(1).max(40),
                label: z.string().trim().max(80).optional(),
              })
              .strict(),
          )
          .min(1)
          .max(12),
        color: color.optional(),
      })
      .strict()
      .superRefine((payload, context) => {
        const ids = new Set(payload.nodes.map((node) => node.id));
        if (ids.size !== payload.nodes.length) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            message: "Concept node IDs must be unique",
          });
        }
        payload.edges.forEach((edge, index) => {
          if (!ids.has(edge.from) || !ids.has(edge.to)) {
            context.addIssue({
              code: z.ZodIssueCode.custom,
              path: ["edges", index],
              message: "Concept edges must reference existing nodes",
            });
          }
        });
      }),
  })
  .strict();

const highlightRegion = z
  .object({
    type: z.literal("highlight_region"),
    ...commandOptions,
    payload: z
      .object({
        x: coordinate,
        y: coordinate,
        w: dimension,
        h: dimension,
        label: z.string().trim().max(120).optional(),
      })
      .strict(),
  })
  .strict();

const clearRegion = z
  .object({
    type: z.literal("clear_region"),
    ...commandOptions,
    payload: z
      .object({
        region: z
          .object({
            x: coordinate,
            y: coordinate,
            w: dimension,
            h: dimension,
          })
          .strict()
          .optional(),
      })
      .strict(),
  })
  .strict();

export const whiteboardCommandSchema = z.discriminatedUnion("type", [
  writeText,
  showFormula,
  drawBox,
  drawArrow,
  drawGraphAxes,
  plotPoints,
  connectConcepts,
  highlightRegion,
  clearRegion,
]);

export type ValidWhiteboardCommand = z.infer<typeof whiteboardCommandSchema>;
type ShapeSpec = Parameters<Editor["createShapes"]>[0][number];

export interface WhiteboardEventInput {
  id: string;
  commandType: string;
  payload: unknown;
  orderIndex?: number;
  createdAt?: string | Date;
}

export interface WhiteboardReplayResult {
  applied: number;
  skipped: number;
  warnings: string[];
}

function tutorMeta(commandId: string, shapeIndex: number) {
  return { gurukula: { source: "tutor", commandId, shapeIndex } };
}

/** Model coordinates start near this y; each answer is shifted onto fresh board space. */
const TEACHING_TOP = 60;
const SECTION_GAP = 140;
const COLLISION_GAP = 24;
/** Text longer than this wraps at WRAP_WIDTH instead of running off as one line. */
const WRAP_AFTER_CHARS = 48;
const WRAP_WIDTH = 560;
const sectionOffsets = new WeakMap<Editor, number>();

function textShape(
  text: string,
  x: number,
  y: number,
  commandId: string,
  shapeIndex: number,
  options: {
    color?: z.infer<typeof color>;
    size?: "s" | "m" | "l" | "xl";
    width?: number;
    font?: "draw" | "mono";
  } = {},
): ShapeSpec {
  const width =
    options.width ?? (text.length > WRAP_AFTER_CHARS ? WRAP_WIDTH : undefined);
  return {
    type: "text",
    x,
    y,
    props: {
      text,
      color: options.color ?? "black",
      size: options.size ?? "m",
      // "draw" is tldraw's handwritten font: the board reads like marker, not a slide.
      font: options.font ?? "draw",
      textAlign: "start",
      autoSize: width === undefined,
      w: width ?? 8,
      scale: 1,
    },
    meta: tutorMeta(commandId, shapeIndex),
  };
}

function geoShape(
  x: number,
  y: number,
  w: number,
  h: number,
  commandId: string,
  shapeIndex: number,
  options: {
    geo?: "rectangle" | "ellipse" | "diamond" | "triangle";
    label?: string;
    color?: z.infer<typeof color>;
    fill?: "none" | "semi" | "solid" | "pattern";
  } = {},
): ShapeSpec {
  return {
    type: "geo",
    x,
    y,
    props: {
      geo: options.geo ?? "rectangle",
      w,
      h,
      color: options.color ?? "blue",
      fill: options.fill ?? "none",
      dash: "draw",
      size: "m",
      labelColor: "black",
      text: options.label ?? "",
      align: "middle",
      verticalAlign: "middle",
      font: "draw",
      growY: 0,
      url: "",
      scale: 1,
    },
    meta: tutorMeta(commandId, shapeIndex),
  };
}

function arrowShape(
  from: { x: number; y: number },
  to: { x: number; y: number },
  commandId: string,
  shapeIndex: number,
  label?: string,
  arrowColor: z.infer<typeof color> = "black",
): ShapeSpec {
  const x = Math.min(from.x, to.x);
  const y = Math.min(from.y, to.y);
  return {
    type: "arrow",
    x,
    y,
    props: {
      start: { x: from.x - x, y: from.y - y },
      end: { x: to.x - x, y: to.y - y },
      bend: 0,
      color: arrowColor,
      fill: "none",
      dash: "draw",
      size: "m",
      arrowheadStart: "none",
      arrowheadEnd: "arrow",
      font: "draw",
      text: label ?? "",
      labelPosition: 0.5,
      labelColor: "black",
      scale: 1,
    },
    meta: tutorMeta(commandId, shapeIndex),
  };
}

/** Where the line from box's centre towards the other box's centre leaves the box, so arrows start and stop at edges. */
function edgePoint(
  box: { x: number; y: number; w: number; h: number },
  toward: { x: number; y: number; w: number; h: number },
) {
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const dx = toward.x + toward.w / 2 - cx;
  const dy = toward.y + toward.h / 2 - cy;
  if (dx === 0 && dy === 0) return { x: cx, y: cy };
  const t = Math.min(
    dx === 0 ? Infinity : box.w / 2 / Math.abs(dx),
    dy === 0 ? Infinity : box.h / 2 / Math.abs(dy),
  );
  return { x: cx + dx * t, y: cy + dy * t };
}

function buildShapes(
  command: ValidWhiteboardCommand,
  commandId: string,
): ShapeSpec[] {
  switch (command.type) {
    case "write_text": {
      const p = command.payload;
      return [
        textShape(p.text, p.x ?? 80, p.y ?? 80, commandId, 0, {
          color: p.color,
          size: p.size,
          width: p.width,
        }),
      ];
    }

    case "show_formula": {
      const p = command.payload;
      return [
        textShape(p.formula, p.x ?? 80, p.y ?? 80, commandId, 0, {
          color: p.color ?? "blue",
          size: "l",
          font: "mono",
        }),
      ];
    }

    case "draw_box": {
      const p = command.payload;
      return [
        geoShape(p.x, p.y, p.w, p.h, commandId, 0, {
          geo: p.shape,
          label: p.label,
          color: p.color,
          fill: p.fill,
        }),
      ];
    }

    case "draw_arrow": {
      const p = command.payload;
      return [arrowShape(p.from, p.to, commandId, 0, p.label, p.color)];
    }

    case "draw_graph_axes": {
      const p = command.payload;
      const colorValue = p.color ?? "black";
      const left = p.x;
      const bottom = p.y + p.height;
      const right = p.x + p.width;
      const top = p.y;
      const shapes: ShapeSpec[] = [
        arrowShape(
          { x: left, y: bottom },
          { x: right, y: bottom },
          commandId,
          0,
          undefined,
          colorValue,
        ),
        arrowShape(
          { x: left, y: bottom },
          { x: left, y: top },
          commandId,
          1,
          undefined,
          colorValue,
        ),
      ];
      if (p.xLabel)
        shapes.push(
          textShape(p.xLabel, right + 12, bottom + 4, commandId, shapes.length),
        );
      if (p.yLabel)
        shapes.push(
          textShape(p.yLabel, left - 12, top - 28, commandId, shapes.length),
        );
      return shapes;
    }

    case "plot_points": {
      const p = command.payload;
      const shapes: ShapeSpec[] = [];
      p.points.forEach((item) => {
        const radius = 7;
        shapes.push(
          geoShape(
            item.x - radius,
            item.y - radius,
            radius * 2,
            radius * 2,
            commandId,
            shapes.length,
            {
              geo: "ellipse",
              color: p.color ?? "red",
              fill: "solid",
            },
          ),
        );
        if (item.label) {
          shapes.push(
            textShape(
              item.label,
              item.x + 10,
              item.y - 12,
              commandId,
              shapes.length,
              { size: "s" },
            ),
          );
        }
      });
      return shapes;
    }

    case "connect_concepts": {
      const p = command.payload;
      const shapes: ShapeSpec[] = [];
      const nodes = new Map(p.nodes.map((node) => [node.id, node]));
      p.nodes.forEach((node) => {
        shapes.push(
          geoShape(
            node.x,
            node.y,
            node.w ?? 180,
            node.h ?? 72,
            commandId,
            shapes.length,
            {
              label: node.label,
              color: p.color ?? "blue",
              fill: "semi",
            },
          ),
        );
      });
      p.edges.forEach((edge) => {
        const from = nodes.get(edge.from)!;
        const to = nodes.get(edge.to)!;
        const fromBox = { x: from.x, y: from.y, w: from.w ?? 180, h: from.h ?? 72 };
        const toBox = { x: to.x, y: to.y, w: to.w ?? 180, h: to.h ?? 72 };
        shapes.push(
          arrowShape(
            edgePoint(fromBox, toBox),
            edgePoint(toBox, fromBox),
            commandId,
            shapes.length,
            edge.label,
            p.color ?? "black",
          ),
        );
      });
      return shapes;
    }

    case "highlight_region": {
      const p = command.payload;
      return [
        geoShape(p.x, p.y, p.w, p.h, commandId, 0, {
          color: "yellow",
          fill: "semi",
          label: p.label,
        }),
      ];
    }

    case "clear_region":
      return [];
  }
}

function getTutorTag(
  shape: ReturnType<Editor["getCurrentPageShapes"]>[number],
) {
  const tag = shape.meta?.gurukula;
  if (!tag || typeof tag !== "object") return null;
  const commandId = (tag as Record<string, unknown>).commandId;
  const shapeIndex = (tag as Record<string, unknown>).shapeIndex;
  if (typeof commandId !== "string" || typeof shapeIndex !== "number")
    return null;
  return { commandId, shapeIndex };
}

function shapeIntersectsRegion(
  editor: Editor,
  shape: ReturnType<Editor["getCurrentPageShapes"]>[number],
  region: { x: number; y: number; w: number; h: number },
) {
  // Use tldraw's computed page bounds so labels, rotated shapes and arrows
  // are intersected using their actual rendered geometry.
  const bounds = editor.getShapePageBounds(shape.id);
  if (!bounds) return false;

  return (
    bounds.minX <= region.x + region.w &&
    bounds.maxX >= region.x &&
    bounds.minY <= region.y + region.h &&
    bounds.maxY >= region.y
  );
}

function clearTutorShapes(
  editor: Editor,
  region?: { x: number; y: number; w: number; h: number },
) {
  const ids = editor
    .getCurrentPageShapes()
    .filter((shape) => getTutorTag(shape) !== null)
    .filter((shape) => !region || shapeIntersectsRegion(editor, shape, region))
    .map((shape) => shape.id);

  if (ids.length > 0) editor.deleteShapes(ids);
}

type PageShape = ReturnType<Editor["getCurrentPageShapes"]>[number];
interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function tutorInfo(shape: PageShape) {
  const tag = shape.meta?.gurukula as Record<string, unknown> | undefined;
  return {
    sectionY: typeof tag?.sectionY === "number" ? tag.sectionY : 0,
    commandType: typeof tag?.commandType === "string" ? tag.commandType : "",
  };
}

function tutorShapes(editor: Editor) {
  return editor.getCurrentPageShapes().filter((shape) => getTutorTag(shape) !== null);
}

function unionBounds(editor: Editor, shapes: PageShape[]): Bounds | null {
  const all = shapes
    .map((shape) => editor.getShapePageBounds(shape.id))
    .filter((bounds): bounds is NonNullable<typeof bounds> => Boolean(bounds));
  if (all.length === 0) return null;
  return {
    minX: Math.min(...all.map((b) => b.minX)),
    minY: Math.min(...all.map((b) => b.minY)),
    maxX: Math.max(...all.map((b) => b.maxX)),
    maxY: Math.max(...all.map((b) => b.maxY)),
  };
}

const contains = (a: Bounds, b: Bounds) =>
  a.minX <= b.minX && a.minY <= b.minY && a.maxX >= b.maxX && a.maxY >= b.maxY;

/** Overlap that looks like a collision; text inside a box (containment) is intended. */
function collides(a: Bounds, b: Bounds) {
  const intersects =
    a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY;
  return intersects && !contains(a, b) && !contains(b, a);
}

/**
 * Each tutor answer (orderIndex 0 starts one) is drawn on fresh board space
 * below everything already on the board, like a teacher moving to a clean
 * panel. The offset is stored on the shapes, so replays reuse it.
 */
function sectionFor(editor: Editor, event: WhiteboardEventInput): number {
  const known = sectionOffsets.get(editor);
  if (event.orderIndex !== 0 && known !== undefined) return known;

  const board = tutorShapes(editor);
  const alreadyDrawn = board.find((shape) => getTutorTag(shape)?.commandId === event.id);
  let offset = 0;
  if (alreadyDrawn) {
    offset = tutorInfo(alreadyDrawn).sectionY;
  } else {
    const bottom = unionBounds(editor, board)?.maxY;
    if (bottom !== undefined) offset = Math.max(0, bottom + SECTION_GAP - TEACHING_TOP);
  }
  sectionOffsets.set(editor, offset);
  return offset;
}

// Overlays and annotations are meant to sit on top of other shapes.
const NO_COLLISION = new Set(["highlight_region", "plot_points", "draw_arrow"]);

/** Moves a newly drawn command down, as a group, until it no longer collides with earlier writing in its section. */
function resolveCollisions(editor: Editor, commandId: string, sectionY: number, commandType: string) {
  if (NO_COLLISION.has(commandType)) return;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const board = tutorShapes(editor);
    const mine = board.filter((shape) => getTutorTag(shape)?.commandId === commandId);
    const group = unionBounds(editor, mine);
    if (!group) return;

    const blocker = board
      .filter((shape) => {
        const info = tutorInfo(shape);
        return (
          getTutorTag(shape)?.commandId !== commandId &&
          shape.type !== "arrow" &&
          info.sectionY === sectionY &&
          !NO_COLLISION.has(info.commandType)
        );
      })
      .map((shape) => editor.getShapePageBounds(shape.id))
      .find((bounds) => bounds && collides(group, bounds));
    if (!blocker) return;

    const dy = blocker.maxY + COLLISION_GAP - group.minY;
    editor.updateShapes(mine.map((shape) => ({ id: shape.id, type: shape.type, y: shape.y + dy })));
  }
}

/** Pans and zooms so the answer currently being taught fills the board. */
export function focusCurrentSection(editor: Editor, animate = true) {
  const sectionY = sectionOffsets.get(editor);
  if (sectionY === undefined) return;
  const bounds = unionBounds(
    editor,
    tutorShapes(editor).filter((shape) => tutorInfo(shape).sectionY === sectionY),
  );
  if (!bounds) return;
  editor.zoomToBounds(
    { x: bounds.minX, y: bounds.minY, w: bounds.maxX - bounds.minX, h: bounds.maxY - bounds.minY },
    { inset: 48, targetZoom: 1, ...(animate ? { animation: { duration: 300 } } : {}) },
  );
}

export function applyWhiteboardEvents(
  editor: Editor,
  events: WhiteboardEventInput[],
): WhiteboardReplayResult {
  const result: WhiteboardReplayResult = {
    applied: 0,
    skipped: 0,
    warnings: [],
  };
  // Callers provide events in canonical creation order (the API sorts by
  // createdAt, then orderIndex). Do not re-sort batches from separate turns:
  // orderIndex intentionally starts at zero for each tutor response.
  for (const event of events) {
    const parsed = whiteboardCommandSchema.safeParse({
      version: 1,
      type: event.commandType,
      payload: event.payload,
    });

    if (!parsed.success) {
      result.skipped += 1;
      result.warnings.push(`Skipped invalid whiteboard event ${event.id}`);
      continue;
    }

    const sectionY = sectionFor(editor, event);

    if (parsed.data.type === "clear_region") {
      const region = parsed.data.payload.region;
      clearTutorShapes(editor, region && { ...region, y: region.y + sectionY });
      // A wiped board starts again at the top.
      if (!region) sectionOffsets.set(editor, 0);
      result.applied += 1;
      continue;
    }

    const shapes = buildShapes(parsed.data, event.id);
    const existingIndexes = new Set(
      editor
        .getCurrentPageShapes()
        .map(getTutorTag)
        .filter((tag) => tag?.commandId === event.id)
        .map((tag) => tag!.shapeIndex),
    );
    const missingShapes = shapes
      .filter((_, index) => !existingIndexes.has(index))
      .map((shape) => ({
        ...shape,
        y: (shape.y ?? 0) + sectionY,
        meta: {
          gurukula: {
            ...(shape.meta?.gurukula as object),
            sectionY,
            commandType: parsed.data.type,
          },
        },
      }));

    if (missingShapes.length > 0) {
      editor.createShapes(missingShapes);
      resolveCollisions(editor, event.id, sectionY, parsed.data.type);
      result.applied += 1;
    } else {
      result.skipped += 1;
    }
  }

  return result;
}
