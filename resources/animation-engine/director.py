"""Roxy's data-only scene adapter for NoCodeHack Animation Engine."""

import json
import math
import sys
import wave
from pathlib import Path

import cv2
import numpy as np
from engine.animation import walk
from engine.camera import Shot
from engine.characters import CharacterSpec, pose
from engine.checks import check
from engine.core import V, ease, rot
from engine.environments import house, lantern, pine, terrain, tower
from engine.export import render
from engine.renderer import Renderer
from engine.review import grid, sheet
from engine.scene import Scene


def compose(project):
    length = project["seconds"]
    flight = project["preset"] == "flight"
    light = project.get("light", "alpine" if flight else "dawn")
    hero = CharacterSpec(
        "Hero", **project.get("actor", {"style": "knit", "body": "#a54241"})
    )
    cast = [
        (CharacterSpec(f"Actor{i + 1}", **c["actor"]), c)
        for i, c in enumerate(project.get("cast", []))
    ]
    beats = project.get("beats", [])
    start = max(0.45, length * 0.10)
    finish = length - start

    def route(t):
        u = ease(start, finish, t) if flight else 0
        return V(2.4 * math.sin(2 * math.pi * u), 0, 15 * u - 7.5 if flight else 0)

    def world(m):
        x = np.linspace(-75, 75, 96)
        terrain(
            m,
            x,
            x,
            lambda a, b: (
                np.maximum(np.abs(a) - 6, 0) * 0.32
                + np.maximum(-b - 18, 0) * (0.52 + 0.24 * np.cos(a * 0.48))
            ),
        )
        rng = np.random.default_rng(project.get("seed", 11))
        for i in range(54):
            side = -1 if i % 2 else 1
            pine(
                m,
                V(side * rng.uniform(5, 12), -0.14, rng.uniform(-20, 17)),
                rng.uniform(3.2, 8),
                i,
            )
        if flight:
            for i in range(7):
                x0, z = (-3.9 if i % 2 else 3.9), -8 + i * 2.6
                m.rod(V(x0, 0, z), V(x0, 1.6, z), 0.045, 44)
                m.box(V(x0 + 0.29, 1.42, z), (0.58, 0.35, 0.05), 32 if i % 2 else 35)
        else:
            tower(m, V(-1.5, 12.55, -7))
            for side in (-1, 1):
                house(m, V(7 * side, 0, -12), w=6, h=5, c=0.4, shop=True)
                lantern(m, V(2 * side, 0.6, -1))

    def animate(m, t):
        origin = route(t)
        moving = flight and start < t < finish
        u = ease(start, finish, t)
        yaw = 0.48 * math.cos(2 * math.pi * u) if flight else 0
        bank = 0.31 * math.sin(2 * math.pi * u) if moving else 0
        action = next((b for b in reversed(beats) if b["at"] <= t), {})
        gesture = action.get("gesture", "ski" if flight else "wave")
        lift = 0.1 * math.sin(t * 5)
        hands = None
        if gesture == "wave":
            hands = [None, origin + V(0.72 + 0.16 * math.sin(11 * t), 2.7 + lift, 0.2)]
        elif gesture == "point":
            hands = [origin + V(-1.14, 2.46, 0), None]
        elif gesture == "cheer":
            hands = [origin + V(0.85 * d, 2.85 + lift, 0.1) for d in (-1, 1)]
        elif gesture == "ski":
            hands = [
                origin + rot(yaw) @ V(0.78 * d, 1.38 + lift, 0.36) for d in (-1, 1)
            ]
        feet = None
        if flight:
            feet = []
            for d in (-1, 1):
                foot = origin + rot(yaw) @ V(0.24 * d, 0.045, 0.05 * d)
                feet.append((foot, None if moving else int(t >= finish)))
                m.box(foot, (0.18, 0.075, 2.36), 32, R=rot(yaw))
                if gesture == "ski":
                    m.rod(
                        hands[(d + 1) // 2],
                        origin + rot(yaw) @ V(0.94 * d, 0.09, -0.95),
                        0.022,
                        35,
                    )
        h, axes = pose(
            m,
            t,
            hero,
            origin,
            yaw=yaw,
            feet=feet,
            hands=hands,
            bank=bank,
            nod=0.045 * math.sin(5 * t),
            turn=action.get("turn", -0.48 * yaw),
            lean=0.19 if moving else 0,
            expression=action.get("expression"),
        )
        if project.get("snow", True):
            m.air.snow(m.eye, t, count=320, span=15)
        if moving:
            m.air.powder(origin + V(0, 0.1, -0.45), (t * 2) % 1, size=0.8)
        elif not flight:
            m.air.breath(h, axes, t)
        for spec, role in cast:
            elapsed = max(0, min(t, role["end"]) - role["start"])
            origin = V(*role["origin"])
            if role["action"] in ("walk", "run"):
                cadence = 3.2 if role["action"] == "run" else 2.1
                steps = max(1, round((role["end"] - role["start"]) * cadence))
                walk(
                    m,
                    elapsed,
                    spec,
                    origin,
                    role["yaw"],
                    cadence=steps / (role["end"] - role["start"]),
                    running=role["action"] == "run",
                )
            else:
                wave_now = role["action"] == "wave" and role["start"] <= t < role["end"]
                hands = (
                    [
                        None,
                        origin
                        + rot(role["yaw"])
                        @ V(0.72 + 0.15 * math.sin(11 * t), 2.7, 0.2),
                    ]
                    if wave_now
                    else None
                )
                pose(m, t, spec, origin, yaw=role["yaw"], hands=hands)
        for prop in project.get("props", []):
            if not prop["start"] <= t <= prop["end"]:
                continue
            f = ease(prop["start"], prop["end"], t)
            pos = V(*prop["from"]) * (1 - f) + V(*prop["to"]) * f
            material = {
                "wood": 44,
                "snow": 24,
                "brass": 48,
                "red": 32,
                "navy": 35,
                "light": 46,
            }[prop["material"]]
            if prop["shape"] == "ball":
                m.ball(pos, np.array(prop["size"]) / 2, material)
            else:
                m.box(pos, prop["size"], material, R=rot(f * prop.get("spin", 0)))

    shots = []
    for i, shot in enumerate(project.get("shots", [])):
        keys = [
            (k["at"], k["eye"], k["aim"], k["fov"], k.get("bank", 0))
            for k in shot["keys"]
        ]
        shots.append(
            Shot(f"shot-{i + 1}", keys[0][0], keys, light=light, sd=0.22, rim=1.65)
        )
    if not shots and flight:
        keys = []
        for t in np.linspace(0, length, 25):
            phase = math.pi * t / length
            keys.append(
                (
                    t,
                    route(t)
                    + V(
                        1.28 * math.cos(phase),
                        2.38 + 0.54 * math.sin(phase),
                        5.5 - 0.85 * math.sin(phase),
                    ),
                    route(t) + V(0, 1.68, 0),
                    48,
                    4 * math.sin(phase * 2),
                )
            )
        shots.append(Shot("carve", 0, keys, light=light, sd=0.17, rim=1.8))
    elif not shots:
        cut = length * 0.32
        shots.append(
            Shot(
                "clock",
                0,
                [
                    (0, (-6, 12, 23), (-1, 10, -7), 52),
                    (cut, (4, 8, 17), (-1, 8, -7), 53),
                ],
                light=light,
                sd=0.32,
            )
        )
        shots.append(
            Shot(
                "reveal",
                cut,
                [
                    (cut, (-0.95, 1.48, 5.85), (0, 1.83, 0), 45),
                    (length, (0.48, 2.45, 3.68), (0, 2.41, 0), 44),
                ],
                light=light,
                sd=0.28,
                rim=1.65,
            )
        )
    cues = [(b["at"], b["effect"]) for b in beats if "effect" in b]
    if not cues:
        cues = [
            (0.2, "wind"),
            (start, "ski" if flight else "chime"),
            (length * 0.72, "pass" if flight else "click"),
        ]
    return Scene(
        length,
        shots,
        world,
        animate,
        cast=(hero, *(spec for spec, _ in cast)),
        cues=cues,
        music=project.get("music", 0.7),
    )


def main():
    mode, folder = sys.argv[1], Path(sys.argv[2])
    project = json.loads((folder / "scene.json").read_text(encoding="utf8"))
    words = project.get("words", [])
    if project.get("narration"):
        words = json.loads((folder / "speech.json").read_text(encoding="utf-8-sig"))
        with wave.open(str(folder / "narration.wav"), "rb") as track:
            duration = track.getnframes() / track.getframerate()
        if duration > project["seconds"]:
            raise ValueError(
                f"Speech lasts {duration:.2f}s. Increase seconds or shorten the narration."
            )
        if not words:
            raise ValueError("No word timings from the Windows voice")
        # Some SAPI voices report progress against a different output sample clock.
        scale = min(1, duration / (words[-1]["s"] + 0.13))
        end = duration
        for word in reversed(words):
            word["e"] = end
            word["s"] = min(word["s"] * scale, end - 0.01)
            end = word["s"]
        if end < 0:
            raise ValueError("Invalid word timings from Windows voice")
    (folder / "words.json").write_text(json.dumps(words, indent=2), encoding="utf8")
    scene = compose(project)
    width = (
        {"draft": 540, "preview": 1080, "final": 2160}[project["quality"]]
        if mode == "render"
        else 540
    )
    renderer = Renderer(scene, width, words)
    try:
        if mode == "preview":
            times = project.get("stills") or [
                scene.length * x for x in (0.1, 0.38, 0.62, 0.88)
            ]
            grid(
                [
                    (
                        f"{t:g}s",
                        cv2.resize(
                            renderer.draw(
                                min(round(30 * t), len(scene.frames()) - 1), still=True
                            ),
                            (270, 480),
                            interpolation=cv2.INTER_AREA,
                        ),
                    )
                    for t in times
                ],
                folder / "grid.jpg",
                4,
            )
            return
        voice = folder / "narration.wav"
        if not voice.exists():
            with wave.open(str(voice), "wb") as track:
                track.setparams((1, 2, 48000, 0, "NONE", "NONE"))
                track.writeframes(bytes(96000))
        movie = folder / "short.mp4"
        render(renderer, voice, scene.frames(), movie, folder / "cache")
    finally:
        renderer.ctx.release()
    sheet(movie)
    review = Renderer(scene, 540, words)
    try:
        check(review, folder, movie)
    finally:
        review.ctx.release()


if __name__ == "__main__":
    main()
