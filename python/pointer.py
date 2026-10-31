"""Pointer helpers that release input even when a drag is interrupted."""

def perform_drag(mouse, points, to_screen, validate, current_position, sleep):
    """Dispatch a drag; release at the actual cursor position on every exit."""
    try:
        mouse.press(coords=to_screen(points[0]))
        for point in points[1:]:
            validate()
            mouse.move(coords=to_screen(point))
            sleep(.005)
    finally:
        # pywinauto.mouse.release defaults to (0, 0), which moves the cursor
        # there before releasing. Keep the drop at the current cursor instead.
        mouse.release(coords=current_position())
