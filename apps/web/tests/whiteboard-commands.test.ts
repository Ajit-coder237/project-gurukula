import { describe, expect, it } from "vitest";
import type { Editor } from "@tldraw/tldraw";
import {
  applyWhiteboardEvents,
  whiteboardCommandSchema,
  type WhiteboardEventInput,
} from "../lib/whiteboard/commands";

interface StoredShape {
  id: string;
  type: string;
  x: number;
  y: number;
  props: Record<string, unknown>;
  meta?: Record<string, unknown>;
}

function createFakeEditor() {
  let shapes: StoredShape[] = [];
  let nextId = 1;

  const editor = {
    getCurrentPageShapes: () => shapes,
    getShapePageBounds: (shapeId: string) => {
      const shape = shapes.find((candidate) => candidate.id === shapeId);
      if (!shape) return undefined;

      const props = shape.props;
      if (shape.type === "arrow") {
        const start = props.start as { x: number; y: number };
        const end = props.end as { x: number; y: number };
        return {
          minX: shape.x + Math.min(start.x, end.x),
          minY: shape.y + Math.min(start.y, end.y),
          maxX: shape.x + Math.max(start.x, end.x),
          maxY: shape.y + Math.max(start.y, end.y),
        };
      }

      const text = typeof props.text === "string" ? props.text : "";
      const width =
        shape.type === "text" && props.autoSize
          ? Math.max(16, text.length * 7)
          : typeof props.w === "number"
            ? props.w
            : 100;
      const height =
        shape.type === "text"
          ? 24
          : typeof props.h === "number"
            ? props.h
            : 100;
      return {
        minX: shape.x,
        minY: shape.y,
        maxX: shape.x + width,
        maxY: shape.y + height,
      };
    },
    createShapes: (newShapes: Array<Record<string, unknown>>) => {
      shapes = [
        ...shapes,
        ...newShapes.map(
          (shape) =>
            ({
              ...shape,
              id: `shape:${nextId++}`,
            }) as unknown as StoredShape,
        ),
      ];
    },
    updateShapes: (updates: Array<{ id: string; y?: number }>) => {
      shapes = shapes.map((shape) => {
        const update = updates.find((candidate) => candidate.id === shape.id);
        return update ? { ...shape, ...update } : shape;
      });
    },
    deleteShapes: (ids: string[]) => {
      const deleted = new Set(ids);
      shapes = shapes.filter((shape) => !deleted.has(shape.id));
    },
  } as unknown as Editor;

  return {
    editor,
    getShapes: () => shapes,
    addStudentShape: () => {
      shapes = [
        ...shapes,
        {
          id: `student:${nextId++}`,
          type: "geo",
          x: 40,
          y: 40,
          props: { w: 120, h: 80 },
        },
      ];
    },
  };
}

function event(
  id: string,
  commandType: string,
  payload: unknown,
  orderIndex = 0,
): WhiteboardEventInput {
  return { id, commandType, payload, orderIndex };
}

describe("whiteboard command contract", () => {
  it("accepts a valid version 1 command and rejects unbounded dimensions", () => {
    const valid = whiteboardCommandSchema.safeParse({
      version: 1,
      type: "draw_box",
      payload: { x: 80, y: 90, w: 220, h: 100, label: "Definition" },
    });
    const invalid = whiteboardCommandSchema.safeParse({
      version: 1,
      type: "draw_box",
      payload: { x: 80, y: 90, w: 50_000, h: 100 },
    });

    expect(valid.success).toBe(true);
    expect(invalid.success).toBe(false);
  });

  it("rejects concept-map edges that point to missing nodes", () => {
    const result = whiteboardCommandSchema.safeParse({
      version: 1,
      type: "connect_concepts",
      payload: {
        nodes: [
          { id: "a", label: "Input", x: 80, y: 80 },
          { id: "b", label: "Output", x: 360, y: 80 },
        ],
        edges: [{ from: "a", to: "missing" }],
      },
    });

    expect(result.success).toBe(false);
  });

  it("creates native text shapes and replays the same event idempotently", () => {
    const { editor, getShapes } = createFakeEditor();
    const boardEvent = event("evt-text", "write_text", {
      text: "A limit describes the value approached",
      x: 100,
      y: 120,
      color: "blue",
    });

    const first = applyWhiteboardEvents(editor, [boardEvent]);
    const second = applyWhiteboardEvents(editor, [boardEvent]);

    expect(first.applied).toBe(1);
    expect(second.skipped).toBe(1);
    expect(getShapes()).toHaveLength(1);
    expect(getShapes()[0].type).toBe("text");
    expect(getShapes()[0].props.text).toBe(
      "A limit describes the value approached",
    );
    expect(
      (getShapes()[0].meta?.gurukula as Record<string, unknown>).commandId,
    ).toBe("evt-text");
  });

  it("maps arrows to tldraw's native endpoint and text properties", () => {
    const { editor, getShapes } = createFakeEditor();
    const result = applyWhiteboardEvents(editor, [
      event("evt-arrow", "draw_arrow", {
        from: { x: 100, y: 120 },
        to: { x: 280, y: 260 },
        label: "tends to",
      }),
    ]);

    expect(result.applied).toBe(1);
    expect(getShapes()).toHaveLength(1);
    expect(getShapes()[0]).toMatchObject({
      type: "arrow",
      x: 100,
      y: 120,
      props: {
        start: { x: 0, y: 0 },
        end: { x: 180, y: 140 },
        text: "tends to",
        arrowheadEnd: "arrow",
      },
    });
    expect(getShapes()[0].props).not.toHaveProperty("richText");
  });

  it("renders graph axes and labels as native tldraw shapes", () => {
    const { editor, getShapes } = createFakeEditor();
    const result = applyWhiteboardEvents(editor, [
      event("evt-axes", "draw_graph_axes", {
        x: 120,
        y: 90,
        width: 420,
        height: 280,
        xLabel: "x",
        yLabel: "f(x)",
      }),
    ]);

    expect(result.applied).toBe(1);
    expect(getShapes()).toHaveLength(4);
    expect(getShapes().filter((shape) => shape.type === "arrow")).toHaveLength(
      2,
    );
    expect(getShapes().filter((shape) => shape.type === "text")).toHaveLength(
      2,
    );
  });

  it("creates concept nodes and their connecting arrows", () => {
    const { editor, getShapes } = createFakeEditor();
    const result = applyWhiteboardEvents(editor, [
      event("evt-map", "connect_concepts", {
        nodes: [
          { id: "cause", label: "Cause", x: 100, y: 100 },
          { id: "effect", label: "Effect", x: 420, y: 100 },
        ],
        edges: [{ from: "cause", to: "effect", label: "leads to" }],
      }),
    ]);

    expect(result.applied).toBe(1);
    expect(getShapes()).toHaveLength(3);
    expect(getShapes().filter((shape) => shape.type === "geo")).toHaveLength(2);
    expect(getShapes().filter((shape) => shape.type === "arrow")).toHaveLength(
      1,
    );
    // The arrow runs from Cause's right edge (x=280) to Effect's left edge (x=420), at mid-height.
    const arrow = getShapes().find((shape) => shape.type === "arrow")!;
    const start = arrow.props.start as { x: number; y: number };
    const end = arrow.props.end as { x: number; y: number };
    expect([arrow.x + start.x, arrow.y + start.y]).toEqual([280, 136]);
    expect([arrow.x + end.x, arrow.y + end.y]).toEqual([420, 136]);
  });

  it("clears tutor-generated shapes without deleting student drawings", () => {
    const { editor, getShapes, addStudentShape } = createFakeEditor();
    applyWhiteboardEvents(editor, [
      event("evt-board-text", "write_text", {
        text: "Tutor note",
        x: 80,
        y: 80,
      }),
    ]);
    addStudentShape();

    const result = applyWhiteboardEvents(editor, [
      event("evt-clear", "clear_region", {}),
    ]);

    expect(result.applied).toBe(1);
    expect(getShapes()).toHaveLength(1);
    expect(getShapes()[0].id).toMatch(/^student:/);
  });

  it("clears only tutor shapes intersecting the requested region", () => {
    const { editor, getShapes } = createFakeEditor();
    applyWhiteboardEvents(editor, [
      event("evt-near", "write_text", { text: "Near", x: 80, y: 80 }),
      event("evt-far", "write_text", { text: "Far away", x: 700, y: 500 }, 1),
    ]);

    // Regions are relative to the current answer's board area.
    const result = applyWhiteboardEvents(editor, [
      event(
        "evt-clear-region",
        "clear_region",
        { region: { x: 40, y: 40, w: 180, h: 90 } },
        2,
      ),
    ]);

    expect(result.applied).toBe(1);
    expect(getShapes()).toHaveLength(1);
    expect(getShapes()[0].props.text).toBe("Far away");
  });

  it("skips malformed persisted events without aborting the replay", () => {
    const { editor, getShapes } = createFakeEditor();
    const result = applyWhiteboardEvents(editor, [
      event("evt-invalid", "draw_arrow", {
        from: { x: 100, y: 100 },
        to: { x: 100, y: 100 },
      }),
      event("evt-valid", "write_text", { text: "Still works" }, 1),
    ]);

    expect(result.applied).toBe(1);
    expect(result.skipped).toBe(1);
    expect(result.warnings).toHaveLength(1);
    expect(getShapes()).toHaveLength(1);
  });

  it("replays events in the supplied chronological batch order", () => {
    const { editor, getShapes } = createFakeEditor();
    const events = [
      event("evt-first", "write_text", { text: "First", x: 80, y: 80 }, 0),
      event("evt-second", "write_text", { text: "Second", x: 80, y: 160 }, 0),
    ];

    const result = applyWhiteboardEvents(editor, events);

    expect(result.applied).toBe(2);
    expect(
      getShapes().map(
        (shape) =>
          shape.meta?.gurukula &&
          (shape.meta.gurukula as Record<string, unknown>).commandId,
      ),
    ).toEqual(["evt-first", "evt-second"]);
  });

  describe("teacher board layout", () => {
    const boundsOf = (editor: Editor, text: string) => {
      const shapes = editor.getCurrentPageShapes() as unknown as StoredShape[];
      const shape = shapes.find((candidate) => candidate.props.text === text)!;
      return editor.getShapePageBounds(shape.id as never)!;
    };

    it("draws each new answer on fresh space below the previous one", () => {
      const { editor } = createFakeEditor();
      applyWhiteboardEvents(editor, [
        event("a1-title", "write_text", { text: "Pipe operators", x: 80, y: 60 }, 0),
        event("a1-box", "draw_box", { x: 80, y: 120, w: 300, h: 120, label: "x %>% f()" }, 1),
      ]);
      applyWhiteboardEvents(editor, [
        event("a2-title", "write_text", { text: "Conditional execution", x: 80, y: 60 }, 0),
      ]);

      const firstAnswerBottom = boundsOf(editor, "x %>% f()").maxY;
      expect(boundsOf(editor, "Conditional execution").minY).toBeGreaterThan(firstAnswerBottom);
    });

    it("keeps positions stable when the same answers are replayed", () => {
      const { editor, getShapes } = createFakeEditor();
      const answers = [
        event("a1", "write_text", { text: "First answer", x: 80, y: 60 }, 0),
        event("a2", "write_text", { text: "Second answer", x: 80, y: 60 }, 0),
      ];
      applyWhiteboardEvents(editor, answers);
      const before = getShapes().map((shape) => shape.y);

      const replay = applyWhiteboardEvents(editor, answers);
      expect(replay.applied).toBe(0);
      expect(getShapes().map((shape) => shape.y)).toEqual(before);
    });

    it("moves text that cuts through a box below it, but keeps a box's own label inside", () => {
      const { editor } = createFakeEditor();
      applyWhiteboardEvents(editor, [
        event("box", "draw_box", { x: 80, y: 120, w: 300, h: 120, label: "Use %>% often" }, 0),
        event("inside", "write_text", { text: "inside", x: 120, y: 150 }, 1),
        event("crossing", "write_text", { text: "if (condition) { code } else { code }", x: 100, y: 230 }, 2),
      ]);

      const box = boundsOf(editor, "Use %>% often");
      expect(boundsOf(editor, "inside").minY).toBe(150);
      expect(boundsOf(editor, "if (condition) { code } else { code }").minY).toBeGreaterThanOrEqual(box.maxY);
    });

    it("wraps long text instead of one endless line, in handwriting", () => {
      const { editor, getShapes } = createFakeEditor();
      applyWhiteboardEvents(editor, [
        event("long", "write_text", { text: "A pipe passes the value on its left as the first argument of the call on its right." }, 0),
      ]);

      expect(getShapes()[0].props).toMatchObject({ autoSize: false, w: 560, font: "draw" });
    });

    it("starts again at the top after the whole board is wiped", () => {
      const { editor } = createFakeEditor();
      applyWhiteboardEvents(editor, [event("old", "write_text", { text: "Old", x: 80, y: 60 }, 0)]);
      applyWhiteboardEvents(editor, [
        event("wipe", "clear_region", {}, 0),
        event("fresh", "write_text", { text: "Fresh", x: 80, y: 60 }, 1),
      ]);

      expect(boundsOf(editor, "Fresh").minY).toBe(60);
    });
  });
});

