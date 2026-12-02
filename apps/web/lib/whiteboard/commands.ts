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
    font?: "sans" | "mono";
  } = {},
): ShapeSpec {
  return {
    type: "text",
    x,
    y,
    props: {
      text,
      color: options.color ?? "black",
      size: options.size ?? "m",
      font: options.font ?? "sans",
      textAlign: "start",
      autoSize: options.width === undefined,
      w: options.width ?? 8,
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
      dash: "solid",
      size: "m",
      labelColor: "black",
      text: options.label ?? "",
      align: "middle",
      verticalAlign: "middle",
      font: "sans",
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
      dash: "solid",
      size: "m",
      arrowheadStart: "none",
      arrowheadEnd: "arrow",
      font: "sans",
      text: label ?? "",
      labelPosition: 0.5,
      labelColor: "black",
      scale: 1,
    },
    meta: tutorMeta(commandId, shapeIndex),
  };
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
        shapes.push(
          arrowShape(
            { x: from.x + (from.w ?? 180) / 2, y: from.y + (from.h ?? 72) / 2 },
            { x: to.x + (to.w ?? 180) / 2, y: to.y + (to.h ?? 72) / 2 },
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

    if (parsed.data.type === "clear_region") {
      clearTutorShapes(editor, parsed.data.payload.region);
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
    const missingShapes = shapes.filter(
      (_, index) => !existingIndexes.has(index),
    );

    if (missingShapes.length > 0) {
      editor.createShapes(missingShapes);
      result.applied += 1;
    } else {
      result.skipped += 1;
    }
  }

  return result;
}
