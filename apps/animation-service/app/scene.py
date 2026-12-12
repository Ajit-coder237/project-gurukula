"""Fixed Manim scene. It reads a validated JSON spec at render time.

User and model text is only ever passed to Manim as data (Text objects);
it is never written into Python source.
"""
from __future__ import annotations

import json
import os

import numpy as np
from manim import (
    BLUE,
    DOWN,
    LEFT,
    UP,
    YELLOW,
    Axes,
    Create,
    Dot,
    FadeIn,
    FadeOut,
    Scene,
    Text,
    VGroup,
    Write,
)

FUNCTIONS = {
    "linear": lambda x: x,
    "square": lambda x: x**2,
    "cube": lambda x: x**3,
    "sin": np.sin,
    "cos": np.cos,
    "exp": np.exp,
    "log": lambda x: np.log(np.maximum(x, 1e-3)),
}


def visible_spans(fn, x_min: float, x_max: float, y_limit: float = 4.0) -> list[tuple[float, float]]:
    """x-intervals where the curve stays on the -4..4 axes, so steep curves stop at the edge."""
    xs = np.linspace(x_min, x_max, 400)
    inside = np.abs(fn(xs)) <= y_limit
    spans, start = [], None
    for x, ok in zip(xs, inside):
        if ok and start is None:
            start = x
        elif not ok and start is not None:
            spans.append((start, prev))
            start = None
        prev = x
    if start is not None:
        spans.append((start, xs[-1]))
    return [(a, b) for a, b in spans if b > a]


class TutorScene(Scene):
    def construct(self) -> None:
        with open(os.environ["SCENE_SPEC"], encoding="utf-8") as handle:
            spec = json.load(handle)

        title = Text(spec["title"], font_size=40).to_edge(UP)
        self.play(Write(title))

        graph = None
        if spec.get("function") or spec.get("points"):
            graph = self._graph(spec, title)

        lines = VGroup()
        for index, step in enumerate(spec.get("steps", [])):
            line = Text(f"{index + 1}. {step}", font_size=24)
            max_width = 6.5 if graph is not None else 12.5
            if line.width > max_width:
                line.scale_to_fit_width(max_width)
            if lines:
                line.next_to(lines, DOWN, aligned_edge=LEFT)
            elif graph is not None:
                line.next_to(graph, direction=np.array([1, 0, 0])).align_to(graph, UP)
            else:
                line.next_to(title, DOWN, buff=0.6).to_edge(LEFT)
            lines.add(line)
            self.play(FadeIn(line, shift=UP * 0.2))
            self.wait(0.8)

        self.wait(1.5)
        self.play(FadeOut(VGroup(title, lines, *([graph] if graph else []))))

    def _graph(self, spec: dict, title: Text) -> VGroup:
        x_min, x_max = spec.get("xRange", [-4, 4])
        axes = Axes(x_range=[x_min, x_max, 1], y_range=[-4, 4, 1], x_length=6, y_length=4.5)
        axes.next_to(title, DOWN, buff=0.4).to_edge(LEFT)
        group = VGroup(axes)
        self.play(Create(axes))
        name = spec.get("function")
        spans = visible_spans(FUNCTIONS[name], x_min, x_max) if name else []
        if spans:
            curves = VGroup(*(axes.plot(FUNCTIONS[name], x_range=[a, b], color=BLUE) for a, b in spans))
            group.add(curves)
            self.play(Create(curves), run_time=2)
        for x, y in spec.get("points", []):
            dot = Dot(axes.c2p(x, float(np.clip(y, -4, 4))), color=YELLOW)
            group.add(dot)
            self.play(FadeIn(dot), run_time=0.3)
        return group
