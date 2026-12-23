import schemdraw
import schemdraw.elements as elm


def draw_box(d, x, y, w, h, title, pins):
    """Draws a rectangular module block with exact pin coordinates and inward labels."""
    d.add(elm.Line().at((x, y)).to((x + w, y)).linewidth(1.8))
    d.add(elm.Line().at((x + w, y)).to((x + w, y + h)).linewidth(1.8))
    d.add(elm.Line().at((x + w, y + h)).to((x, y + h)).linewidth(1.8))
    d.add(elm.Line().at((x, y + h)).to((x, y)).linewidth(1.8))

    # Centered module title
    d.add(elm.Label().at((x + w / 2, y + h / 2)).label(title, halign='center', valign='center'))

    coords = {}
    pad = 0.22
    for name, side, offset in pins:
        if side == 'top':
            px, py = x + offset, y + h
            d.add(elm.Dot().at((px, py)))
            d.add(elm.Label().at((px, py - pad)).label(name, halign='center', valign='top'))
        elif side == 'bottom':
            px, py = x + offset, y
            d.add(elm.Dot().at((px, py)))
            d.add(elm.Label().at((px, py + pad)).label(name, halign='center', valign='bottom'))
        elif side == 'left':
            px, py = x, y + offset
            d.add(elm.Dot().at((px, py)))
            d.add(elm.Label().at((px + pad, py)).label(name, halign='left', valign='center'))
        elif side == 'right':
            px, py = x + w, y + offset
            d.add(elm.Dot().at((px, py)))
            d.add(elm.Label().at((px - pad, py)).label(name, halign='right', valign='center'))
        coords[name] = (px, py)
    return coords


with schemdraw.Drawing(file='mighty_jofo_clean.svg', show=False) as d:
    d.config(unit=2.2, fontsize=10)

    GND_Y = -6.0  # Unified bottom ground return bus y-coordinate

    # 1. Power Entry: 6xAA NiMH Battery Pack (~7.2V)
    d.add(elm.Battery().at((0, 0)).up().length(6.0))
    d.add(elm.Label().at((-0.9, 3.0)).label('6xAA NiMH\n(~7.2V)', halign='right', valign='center'))
    d.add(elm.Label().at((-0.35, 5.4)).label('+', halign='right', valign='center'))
    d.add(elm.Label().at((-0.35, 0.6)).label('−', halign='right', valign='center'))
    # Battery negative return down to Common GND Bus + master reference symbol
    d.add(elm.Line().at((0, 0)).to((0, GND_Y)).linewidth(2.2))
    d.add(elm.Ground().at((0, GND_Y)))

    # 2. 5A Inline Fuse & Power Toggle Switch
    d.add(elm.Fuse().at((0, 6.0)).right().length(3.6).label('F1: 5A Fuse', loc='top'))
    d.add(elm.Switch().at((3.6, 6.0)).right().length(3.6).label('SW1: Power', loc='top'))

    # 3. 1000 uF Buffer Capacitor (Bridging +7.2V Bus to Common GND Bus)
    d.add(elm.Line().at((7.2, 6.0)).right().length(2.3))
    d.add(elm.Dot().at((9.5, 6.0)))
    d.add(elm.Capacitor(polar=True).at((9.5, 6.0)).down().length(6.0).label('C1: 1000 µF\n(16V)', loc='right'))
    d.add(elm.Label().at((9.15, 3.6)).label('+', halign='right', valign='center'))
    d.add(elm.Label().at((9.15, 2.3)).label('−', halign='right', valign='center'))
    d.add(elm.Line().at((9.5, 0)).to((9.5, GND_Y)))
    d.add(elm.Dot().at((9.5, GND_Y)))

    # 4. Main Switched +7.2V Bus (Top Horizontal Line)
    d.add(elm.Line().at((9.5, 6.0)).right().length(21.0).linewidth(2.2))
    d.add(elm.Label().at((20.0, 6.3)).label('Switched +7.2V Main Bus', halign='center', valign='bottom'))

    # 5. Unified Common Ground (GND) Return Bus (Bottom Horizontal Line)
    d.add(elm.Line().at((0, GND_Y)).to((30.5, GND_Y)).linewidth(2.2))
    d.add(elm.Label().at((15.25, GND_Y - 0.35)).label('Common Ground (GND) Bus — Returns to Battery (−)', halign='center', valign='top'))

    # --- BRANCH 1: DS35MG 35kg Servo (Direct +7.2V for Full Torque & Speed) ---
    d.add(elm.Dot().at((14.5, 6.0)))
    d.add(elm.Line().at((14.5, 6.0)).down().length(1.8))
    m1 = draw_box(d, x=12.5, y=1.2, w=4.0, h=3.0, title='DS35MG\n(35kg Servo)', pins=[
        ('PWR', 'top', 2.0),
        ('GND', 'bottom', 2.0),
        ('SIG', 'right', 1.5),
    ])
    d.add(elm.Line().at(m1['GND']).to((14.5, GND_Y)))
    d.add(elm.Dot().at((14.5, GND_Y)))

    # --- BRANCH 2: DC-DC Buck Converter (7.2V -> 5.0V) + A0090 Micro Servo ---
    d.add(elm.Dot().at((22.0, 6.0)))
    d.add(elm.Line().at((22.0, 6.0)).down().length(1.8))
    buck = draw_box(d, x=19.8, y=1.2, w=4.4, h=3.0, title='DC-DC Buck\n(Set to 5.0V)', pins=[
        ('IN+', 'top', 2.2),
        ('IN-', 'left', 1.5),
        ('OUT+', 'bottom', 2.2),
        ('OUT-', 'right', 1.5),
    ])
    # Buck IN- and OUT- routed straight down to Common GND Bus
    d.add(elm.Line().at(buck['IN-']).to((18.7, 2.7)))
    d.add(elm.Line().at((18.7, 2.7)).to((18.7, GND_Y)))
    d.add(elm.Dot().at((18.7, GND_Y)))

    d.add(elm.Line().at(buck['OUT-']).to((25.3, 2.7)))
    d.add(elm.Line().at((25.3, 2.7)).to((25.3, GND_Y)))
    d.add(elm.Dot().at((25.3, GND_Y)))

    # Regulated 5.0V Line to A0090 Micro Servo
    d.add(elm.Line().at(buck['OUT+']).to((22.0, -1.6)))
    d.add(elm.Label().at((21.75, -0.9)).label('+5.0V', halign='right', valign='center'))
    m2 = draw_box(d, x=20.0, y=-4.6, w=4.0, h=3.0, title='A0090\n(Micro Servo)', pins=[
        ('PWR', 'top', 2.0),
        ('GND', 'bottom', 2.0),
        ('SIG', 'right', 1.5),
    ])
    d.add(elm.Line().at(m2['GND']).to((22.0, GND_Y)))
    d.add(elm.Dot().at((22.0, GND_Y)))

    # --- BRANCH 3: Arduino Uno Q (Far Right, Powered via VIN Pin) ---
    d.add(elm.Dot().at((30.5, 6.0)))
    d.add(elm.Line().at((30.5, 6.0)).down().length(1.8))
    uno = draw_box(d, x=28.3, y=-4.6, w=4.4, h=8.8, title='Arduino\nUno Q', pins=[
        ('VIN', 'top', 2.2),
        ('GND', 'bottom', 2.2),
        ('D10', 'left', 4.8),
        ('D9', 'left', 1.5),
    ])
    d.add(elm.Line().at(uno['GND']).to((30.5, GND_Y)))

    # --- ORTHOGONAL PWM SIGNAL ROUTING (Thin Control Lines) ---
    # D9 -> A0090 SIG (Direct horizontal line at y = -3.1)
    d.add(elm.Line().at(uno['D9']).to(m2['SIG']).color('seagreen').linewidth(1.1))
    d.add(elm.Label().at((26.8, -2.95)).label('D9 PWM', halign='center', valign='bottom').color('seagreen'))

    # D10 -> DS35MG SIG (Routed cleanly through the y = -0.25 corridor)
    p_d10 = uno['D10']   # (28.3, 0.2)
    p_m1 = m1['SIG']     # (16.5, 2.7)
    d.add(elm.Line().at(p_d10).to((26.8, p_d10[1])).color('royalblue').linewidth(1.1))
    d.add(elm.Line().at((26.8, p_d10[1])).to((26.8, -0.25)).color('royalblue').linewidth(1.1))
    d.add(elm.Line().at((26.8, -0.25)).to((17.6, -0.25)).color('royalblue').linewidth(1.1))
    d.add(elm.Label().at((20.35, -0.12)).label('D10 PWM', halign='center', valign='bottom').color('royalblue'))
    d.add(elm.Line().at((17.6, -0.25)).to((17.6, p_m1[1])).color('royalblue').linewidth(1.1))
    d.add(elm.Line().at((17.6, p_m1[1])).to(p_m1).color('royalblue').linewidth(1.1))

    d.save('mighty_jofo_clean2.png', dpi=300)

print("Saved clean schematic to mighty_jofo_clean.svg and mighty_jofo_clean2.png")