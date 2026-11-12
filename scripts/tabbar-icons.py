"""
生成底部 tabBar 图标：81×81 透明 PNG，线稿风格。
在 4 倍画布上绘制再缩小，得到抗锯齿边缘。

用法（改颜色 / 粗细后重跑）：
    python scripts/tabbar-icons.py
输出到 src/static/tabbar/，每张图标两个版本：
    tab-items.png / tab-items-active.png ...
"""

from pathlib import Path

from PIL import Image, ImageDraw

SIZE = 81          # uni-app 推荐的 tabBar 图标尺寸
SCALE = 4          # 先按 4 倍画，再缩回去
STROKE = 6         # 线宽，相对 81 的画布

COLOR_IDLE = "#8b948d"
COLOR_ACTIVE = "#2f6f4f"

OUT_DIR = Path(__file__).resolve().parent.parent / "src" / "static" / "tabbar"


class Pen:
    """把 81 坐标系里的绘图换算到放大的画布上。"""

    def __init__(self, draw: ImageDraw.ImageDraw, w: int):
        self.draw = draw
        self.w = w
        self.cap = w / 2

    def p(self, *points):
        return [tuple(v * SCALE for v in pt) for pt in points]

    def line(self, points):
        """折线，端点补圆当圆头。"""
        pts = self.p(*points)
        self.draw.line(pts, fill=self.color, width=self.w, joint="curve")
        for x, y in (pts[0], pts[-1]):
            self.draw.ellipse((x - self.cap, y - self.cap, x + self.cap, y + self.cap), fill=self.color)

    def rrect(self, box):
        self.draw.rounded_rectangle(
            [v * SCALE for v in box], radius=7 * SCALE, outline=self.color, width=self.w
        )

    def arc(self, box, start, end):
        self.draw.arc([v * SCALE for v in box], start, end, fill=self.color, width=self.w)
        # 弧线两端也补圆头，保持和折线一致
        import math

        cx = (box[0] + box[2]) / 2 * SCALE
        cy = (box[1] + box[3]) / 2 * SCALE
        rx = (box[2] - box[0]) / 2 * SCALE
        ry = (box[3] - box[1]) / 2 * SCALE
        for deg in (start, end):
            rad = math.radians(deg)
            x = cx + rx * math.cos(rad)
            y = cy + ry * math.sin(rad)
            self.draw.ellipse((x - self.cap, y - self.cap, x + self.cap, y + self.cap), fill=self.color)

    def circle(self, box):
        self.draw.ellipse([v * SCALE for v in box], outline=self.color, width=self.w)


def draw_items(pen: Pen):
    """库存：带盖的箱子。"""
    pen.rrect((16, 23, 65, 64))
    pen.line([(16, 35), (65, 35)])


def draw_dashboard(pen: Pen):
    """看板：2×2 宫格。"""
    pen.rrect((15, 15, 37, 37))
    pen.rrect((44, 15, 66, 37))
    pen.rrect((15, 44, 37, 66))
    pen.rrect((44, 44, 66, 66))


def draw_shopping(pen: Pen):
    """待购：购物袋。"""
    pen.rrect((17, 31, 64, 67))
    pen.arc((27, 17, 54, 44), 180, 360)


def draw_report(pen: Pen):
    """月报：一块面板 + 一条上扬的折线。"""
    pen.rrect((14, 15, 67, 67))
    pen.line([(23, 51), (34, 39), (45, 46), (58, 28)])


def draw_profile(pen: Pen):
    """我的：人像。"""
    pen.circle((28, 13, 53, 38))
    pen.arc((18, 41, 63, 86), 180, 360)


ICONS = {
    "items": draw_items,
    "dashboard": draw_dashboard,
    "report": draw_report,
    "shopping": draw_shopping,
    "profile": draw_profile,
}

# 个别图标要跟现有 tabBar 配色对齐（pages.json 的 color / selectedColor）
COLOR_OVERRIDES = {
    "report": ("#a08a5f", "#9a6514"),
}


def render(icon, color):
    canvas = Image.new("RGBA", (SIZE * SCALE, SIZE * SCALE), (0, 0, 0, 0))
    pen = Pen(ImageDraw.Draw(canvas), STROKE * SCALE)
    pen.color = color
    icon(pen)
    return canvas.resize((SIZE, SIZE), Image.LANCZOS)


def main():
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for name, icon in ICONS.items():
        idle, active = COLOR_OVERRIDES.get(name, (COLOR_IDLE, COLOR_ACTIVE))
        render(icon, idle).save(OUT_DIR / f"tab-{name}.png")
        render(icon, active).save(OUT_DIR / f"tab-{name}-active.png")
    print(f"已生成 {len(ICONS) * 2} 张图标 → {OUT_DIR}")


if __name__ == "__main__":
    main()
