export type TeachingMode =
  | "lecture"
  | "socratic"
  | "problem_solving"
  | "quiz"
  | "revision"
  | "exam_prep";

export type ExplanationStyle =
  | "simple"
  | "standard_university"
  | "exam_focused"
  | "intuitive"
  | "formal_proof";

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonObject | JsonValue[];

export interface JsonObject {
  [key: string]: JsonValue;
}

export type WhiteboardCommandType =
  | "write_text"
  | "draw_arrow"
  | "draw_box"
  | "draw_graph_axes"
  | "plot_points"
  | "connect_concepts"
  | "clear_region"
  | "highlight_region"
  | "show_formula";

export interface SourceCitation {
  chunkId: string;
  materialId: string;
  title: string;
  snippet: string;
  pageNumber?: number;
  slideNumber?: number;
  sectionLabel?: string;
}

export interface TutorResponsePayload {
  answer: string;
  checkForUnderstanding: string;
  practiceTask: string;
  citations: SourceCitation[];
  whiteboardActions: WhiteboardCommand[];
  recommendAnimation?: AnimationRequest;
}

/** Version 1 is the first stable tutor-to-canvas command contract. */
export interface WhiteboardCommand {
  version?: 1;
  type: WhiteboardCommandType;
  payload: JsonObject;
  delayMs?: number;
}

export interface AnimationRequest {
  conceptType:
    | "graphing_functions"
    | "calculus_intuition"
    | "geometric_transformations"
    | "probability_statistics"
    | "algorithm_data_structures";
  /** Data for the animation service's fixed scene template; never code. */
  spec: {
    title: string;
    steps: string[];
    function?: "linear" | "square" | "cube" | "sin" | "cos" | "exp" | "log" | null;
    points: [number, number][];
    xRange: [number, number];
  };
}

export interface MasteryDelta {
  topicId: string;
  confidenceDelta: number;
  evidence: string;
  misconceptionCategory?: string;
}

export * from "./classroom.js";
