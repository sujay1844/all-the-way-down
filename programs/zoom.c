// zoom.c: DIVE. The Mandelbrot set, falling inwards by doubling. Coordinates are fixed point with
// 28 bits after the point, so 32-bit multiplies are all it takes to go 32768 times deeper.
// The picture is its own notebook: a dive keeps every pixel already worked out and fills the gaps.

enum { DIVE_WIDTH = 160, DIVE_HEIGHT = 112, HALF_WIDTH = 80, HALF_HEIGHT = 56, DEEPEST = 15, SIGHTS = 4 };

// Palette. The picture uses 0 for the inside of the set and 128..191 outside. Adding 64 to any of
// those gives a brighter twin, which is how the aiming marks are drawn over it.
enum { DIVE_INSIDE = 0, MARKED = 64, DIVE_BANDS = 128 };

const int band_colors[9] = {
  0x0B1040, 0x1F4FA8, 0x35B8D8, 0xF2FBE8, 0xFFC04A, 0xE8503A, 0x8A1C5C, 0x2C1050, 0x0B1040
};

// Places worth falling into: {x, y}.
const int sights[SIGHTS][2] = {
  {-27137904, 256701096}, {-208221340, 36632856}, {0, 268435456}, {-199620000, 35386700}
};


int corner_x, corner_y;  // the top left of the picture
int spacing;             // from one pixel to the next
int dive_depth, dive_limit;
int aim_x, aim_y, aim_shown, self_driving, rest_ticks, sight;

// Where the refining sweep has got to. block is the size of the squares being painted.
int block, sweep_x, sweep_y;
int known_left, known_top, known_right, known_bottom;  // a region that is already exact

// How many steps until the point flies away, or 0 if it seems to stay for ever.
int escape_time(int point_x, int point_y, int limit) {
  int x = 0, y = 0;
  for (int steps = 1; steps < limit; steps++) {
    int x_squared = __mulh(x, x), y_squared = __mulh(y, y);
    if (x_squared + y_squared > 4 << 24) return steps;
    y = (__mulh(x << 1, y << 1) << 3) + point_y;
    x = ((x_squared - y_squared) << 4) + point_x;
  }
  return 0;
}

int shade_point(int column, int row) {
  int steps = escape_time(corner_x + column * spacing, corner_y + row * spacing, dive_limit);
  return steps ? DIVE_BANDS + (steps * 2 & 63) : DIVE_INSIDE;
}

void restart_sweep(int first_block) {
  block = first_block;
  sweep_x = sweep_y = 0;
  known_left = known_top = known_right = known_bottom = 0;
}

// Works out one square of the picture and moves the sweep on.
void refine(void) {
  int column = sweep_x, row = sweep_y, size = block;
  sweep_x += block;
  if (sweep_x >= DIVE_WIDTH) {
    sweep_x = 0;
    sweep_y += block;
    if (sweep_y >= DIVE_HEIGHT) {
      sweep_y = 0;
      block >>= 1;
    }
  }
  int coarse = size * 2 - 1;
  if (size < 8 && !((column | row) & coarse)) return;  // known from the coarser sweep
  if (column >= known_left && column < known_right && row >= known_top && row < known_bottom) return;

  unsigned char *pixel = SCREEN + row * SCREEN_WIDTH + column;
  int color = -1;
  if (size <= 2) {
    // If the four known points around this one agree, it almost certainly does too.
    int across = column & ~coarse, down = row & ~coarse;
    if (across + size * 2 < DIVE_WIDTH && down + size * 2 < DIVE_HEIGHT) {
      const unsigned char *around = SCREEN + down * SCREEN_WIDTH + across;
      int first = around[0] & ~MARKED;
      if (first == (around[size * 2] & ~MARKED) && first == (around[size * 2 * SCREEN_WIDTH] & ~MARKED) &&
          first == (around[size * 2 * SCREEN_WIDTH + size * 2] & ~MARKED)) color = first;
    }
  }
  if (color < 0) color = shade_point(column, row);
  if (size == 1) {
    *pixel = color | (*pixel & MARKED);
    return;
  }
  for (int line = 0; line < size; line++) {
    for (int i = 0; i < size; i++) pixel[i] = color | (pixel[i] & MARKED);
    pixel += SCREEN_WIDTH;
  }
}

// Shows or hides the four corner marks around the aiming point, by flipping one bit per pixel.
void flip_marks(void) {
  unsigned char *middle = SCREEN + aim_y * SCREEN_WIDTH + aim_x;
  for (int side = -1; side <= 1; side += 2) {
    for (int i = 5; i < 12; i++) {
      middle[side * i] ^= MARKED;
      middle[side * i * SCREEN_WIDTH] ^= MARKED;
    }
  }
}

void show_marks(int shown) {
  if (shown != aim_shown) flip_marks();
  aim_shown = shown;
}

void rotate_bands(void) {
  int offset = frame_now >> 2;
  for (int i = 0; i < 64; i++) {
    int color = palette_full[DIVE_BANDS + ((i - offset) & 63)];
    PALETTE[DIVE_BANDS + i] = color;
    PALETTE[DIVE_BANDS + MARKED + i] = 0xFFFFFF;
  }
}

void draw_dive_panel(void) {
  fill_rect(0, DIVE_HEIGHT, SCREEN_WIDTH, SCREEN_HEIGHT - DIVE_HEIGHT, PANEL);
  int x = draw_text(3, 114, format_number(1 << dive_depth), TEXT);
  draw_text(x, 114, "* DEEPER", LABEL);
  x = draw_text(96, 114, "A", TEXT);
  x = draw_text(x + 1, 114, "DIVE", LABEL);
  x = draw_text(x + 5, 114, "B", TEXT);
  draw_text(x + 1, 114, "RISE", LABEL);
}

void set_dive_limit(void) {
  dive_limit = 60 + dive_depth * 12;
}

// Stretches the picture a little around a fixed point, in place. Every pixel is copied from one
// nearer that point, so working from the edges inwards never reads a pixel already replaced.
// phase varies which pixels get doubled, so repeated stretches do not smear the same ones.
void stretch(int still_x, int still_y, int phase) {
  unsigned char from_column[DIVE_WIDTH];
  for (int x = 0; x < DIVE_WIDTH; x++) from_column[x] = still_x + ((x - still_x) * 57 + (x < still_x ? -phase : phase)) / 64;
  int top = 0, bottom = DIVE_HEIGHT - 1;
  while (top <= bottom) {
    int row = top < still_y ? top++ : bottom--;
    int from_row = still_y + ((row - still_y) * 57 + (row < still_y ? -phase : phase)) / 64;
    unsigned char *to = SCREEN + row * SCREEN_WIDTH;
    const unsigned char *from = SCREEN + from_row * SCREEN_WIDTH;
    for (int x = 0; x < still_x; x++) to[x] = from[from_column[x]];
    for (int x = DIVE_WIDTH - 1; x >= still_x; x--) to[x] = from[from_column[x]];
  }
}

// Doubles the size of the half-size window whose corner is at (left, top).
void dive(int left, int top) {
  unsigned char *saved = workspace;
  show_marks(0);
  for (int y = 0; y < HALF_HEIGHT; y++) {
    const unsigned char *from = SCREEN + (top + y) * SCREEN_WIDTH + left;
    for (int x = 0; x < HALF_WIDTH; x++) *saved++ = from[x];
  }
  for (int i = 0; i < 6; i++) {
    next_frame();
    stretch(clamp(left * 2, 0, DIVE_WIDTH - 1), clamp(top * 2, 0, DIVE_HEIGHT - 1), i * 27 & 63);
  }
  // Finish exactly: every saved pixel becomes the top left of a square of four.
  saved = workspace;
  for (int y = 0; y < HALF_HEIGHT; y++) {
    unsigned char *to = SCREEN + y * 2 * SCREEN_WIDTH;
    for (int x = 0; x < HALF_WIDTH; x++) {
      int color = *saved++;
      to[0] = to[1] = to[SCREEN_WIDTH] = to[SCREEN_WIDTH + 1] = color;
      to += 2;
    }
  }
  corner_x += left * spacing;
  corner_y += top * spacing;
  spacing >>= 1;
  dive_depth++;
  set_dive_limit();
  restart_sweep(1);
  draw_dive_panel();
}

// The way back up: shrink the picture into the middle and work out what surrounds it.
void rise(void) {
  unsigned char *saved = workspace;
  show_marks(0);
  for (int y = 0; y < DIVE_HEIGHT; y += 2) {
    for (int x = 0; x < DIVE_WIDTH; x += 2) *saved++ = SCREEN[y * SCREEN_WIDTH + x];
  }
  fill_rect(0, 0, DIVE_WIDTH, DIVE_HEIGHT, DIVE_INSIDE);
  saved = workspace;
  for (int y = 0; y < HALF_HEIGHT; y++) {
    unsigned char *to = SCREEN + (y + HALF_HEIGHT / 2) * SCREEN_WIDTH + HALF_WIDTH / 2;
    for (int x = 0; x < HALF_WIDTH; x++) to[x] = *saved++;
  }
  spacing <<= 1;
  corner_x -= HALF_WIDTH / 2 * spacing;
  corner_y -= HALF_HEIGHT / 2 * spacing;
  dive_depth--;
  set_dive_limit();
  restart_sweep(4);  // squares that fit exactly around the middle
  known_left = HALF_WIDTH / 2;
  known_right = known_left + HALF_WIDTH;
  known_top = HALF_HEIGHT / 2;
  known_bottom = known_top + HALF_HEIGHT;
  draw_dive_panel();
}

void start_at_surface(void) {
  spacing = 5400000;
  dive_depth = 0;
  corner_x = -200000000 - 80 * spacing + 20000000;
  corner_y = -56 * spacing;
  aim_x = HALF_WIDTH;
  aim_y = HALF_HEIGHT;
  aim_shown = 0;
  set_dive_limit();
  restart_sweep(8);
  fill_rect(0, 0, DIVE_WIDTH, DIVE_HEIGHT, DIVE_INSIDE);
  draw_dive_panel();
}

void drive_dive(void) {
  if (block || ++rest_ticks < 40) return;
  rest_ticks = 0;
  if (dive_depth < DEEPEST) {
    int target_x = (sights[sight][0] - corner_x) / spacing, target_y = (sights[sight][1] - corner_y) / spacing;
    dive(clamp(target_x - HALF_WIDTH / 2, 0, HALF_WIDTH), clamp(target_y - HALF_HEIGHT / 2, 0, HALF_HEIGHT));
    return;
  }
  sight = (sight + 1) % SIGHTS;
  fade_out();
  start_at_surface();
  set_brightness(256);
}

void steer_dive(void) {
  int move_x = keys_held & KEY_LEFT ? -1 : keys_held & KEY_RIGHT ? 1 : 0;
  int move_y = keys_held & KEY_UP ? -1 : keys_held & KEY_DOWN ? 1 : 0;
  if (move_x || move_y || !aim_shown) {
    show_marks(0);
    aim_x = clamp(aim_x + move_x, 12, DIVE_WIDTH - 13);
    aim_y = clamp(aim_y + move_y, 12, DIVE_HEIGHT - 13);
    show_marks(1);
  }
  if (keys_pressed & KEY_A && dive_depth < DEEPEST) {
    dive(clamp(aim_x - HALF_WIDTH / 2, 0, HALF_WIDTH), clamp(aim_y - HALF_HEIGHT / 2, 0, HALF_HEIGHT));
    aim_x = HALF_WIDTH;
    aim_y = HALF_HEIGHT;
  }
  if (keys_pressed & KEY_B && dive_depth > 0) rise();
}

void run_dive(void) {
  set_brightness(256);
  set_shared_colors();
  set_color(DIVE_INSIDE + MARKED, 0xFFFFFF);
  for (int i = 0; i < 64; i++) palette_full[DIVE_BANDS + i] = mix(band_colors[i >> 3], band_colors[(i >> 3) + 1], (i & 7) * 32);
  self_driving = 1;
  rest_ticks = sight = 0;
  start_at_surface();
  while (!quit) {
    next_frame();
    rotate_bands();
    if (keys_held & ~KEY_START) self_driving = 0;
    if (idle_ticks > 900) self_driving = 1;
    if (self_driving) {
      show_marks(0);
      drive_dive();
    } else {
      steer_dive();
    }
    // Spend whatever is left of this tick making the picture sharper.
    while (block && FRAME == frame_now) refine();
  }
}
