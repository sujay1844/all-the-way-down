// worm.c: WORM. Eat glowing seeds to grow; five seeds open a hole to the next layer down.
// The worm is a chain of balls gliding from square to square. Each tick wipes the squares it
// covers and draws every ball again, slightly further along.

enum { FIELD_COLUMNS = 20, FIELD_ROWS = 14, FIELD_TOP = 8, TILE = 8, LONGEST = 128, SEEDS_NEEDED = 5 };
enum { SOIL = 0, ROCK = 1, SEED = 2, HOLE = 3 };

enum {
  WORM_SOIL = 8,    // 6 shades
  WORM_ROCK = 16,   // 4 shades
  WORM_SEED = 24,   // 4 shades, pulsing
  WORM_HOLE = 32,   // 4 rings, turning
  WORM_LUMP = 40,   // a swallowed seed, 3 shades
  WORM_BODY = 64    // 32 steps from head to tail, 3 shades each
};

const int layer_colors[4][3] = {  // soil, rock, worm
  {0x5A3A22, 0x9A8468, 0xF08AA0}, {0x3E2A4C, 0x7F78A8, 0xFFB454}, {0x1E4038, 0x6A9484, 0xE87AD0}, {0x4A1E1E, 0x9C6450, 0x7CE0D0}
};


#define FIELD ((unsigned char (*)[FIELD_COLUMNS])workspace)
#define BODY  ((struct square *)(workspace + 280))  // where each ball is, the head first

struct square { short x, y; };

int worm_length, growing, facing_x, facing_y;
int glide, step_ticks;            // progress from one square to the next
int layer, seeds_eaten, worm_score, worm_best;
int crashed, leaving;             // ticks since the crash; or whether the head is down the hole
int bulge;                        // which ball the last seed has reached

int turn_queue[2], turns_waiting;

void draw_tile(int column, int row) {
  unsigned char *pixel = SCREEN + (FIELD_TOP + row * TILE) * SCREEN_WIDTH + column * TILE;
  int kind = FIELD[row][column];
  if (kind == ROCK) {
    for (int y = 0; y < TILE; y++) {
      for (int x = 0; x < TILE; x++) {
        int shade = y == 0 || x == 0 ? 3 : y == TILE - 1 || x == TILE - 1 ? 0 : 1 + (((x * 3 + y * 5 + column * row) & 7) == 0);
        pixel[x] = WORM_ROCK + shade;
      }
      pixel += SCREEN_WIDTH;
    }
    return;
  }
  // Soil: two flat shades in a chequer, with a pebble in some squares.
  int soil = WORM_SOIL + ((column + row) & 1);
  int four_pixels = soil * 0x01010101;
  unsigned char *line = pixel;
  for (int y = 0; y < TILE; y++) {
    ((int *)line)[0] = four_pixels;
    ((int *)line)[1] = four_pixels;
    line += SCREEN_WIDTH;
  }
  int speck = column * 37 + row * 101;
  if (!(speck & 3)) {
    pixel += (speck >> 2 & 3) * SCREEN_WIDTH + SCREEN_WIDTH + (speck >> 4 & 3) + 1;
    pixel[0] = WORM_SOIL + 3;
    pixel[1] = pixel[SCREEN_WIDTH] = WORM_SOIL + 2;
  }
}

// A seed or a hole: rings of colour around the middle of a square.
void draw_rings(int column, int row, int first_color) {
  unsigned char *pixel = SCREEN + (FIELD_TOP + row * TILE) * SCREEN_WIDTH + column * TILE;
  for (int y = 0; y < TILE; y++) {
    int down = absolute(y * 2 - 7);
    for (int x = 0; x < TILE; x++) {
      int across = absolute(x * 2 - 7);
      int ring = (down > across ? down * 2 + across : across * 2 + down) * 13 >> 6;
      if (first_color == WORM_SEED) ring++;
      if (ring < 4) pixel[x] = first_color + ring;
    }
    pixel += SCREEN_WIDTH;
  }
}

void draw_ball(int x, int y, int color) {
  unsigned char *pixel = SCREEN + (FIELD_TOP + y) * SCREEN_WIDTH + x;
  int light = color + 2, face = color + 1, dark = color;
  pixel[2] = pixel[3] = pixel[4] = pixel[5] = light;
  pixel += SCREEN_WIDTH;
  pixel[1] = pixel[2] = pixel[3] = pixel[4] = light;
  pixel[5] = pixel[6] = face;
  for (int line = 0; line < 3; line++) {
    pixel += SCREEN_WIDTH;
    pixel[0] = pixel[1] = pixel[2] = light;
    pixel[3] = pixel[4] = pixel[5] = pixel[6] = face;
    pixel[7] = dark;
  }
  pixel += SCREEN_WIDTH;
  pixel[0] = pixel[1] = pixel[2] = pixel[3] = pixel[4] = pixel[5] = face;
  pixel[6] = pixel[7] = dark;
  pixel += SCREEN_WIDTH;
  pixel[1] = pixel[2] = pixel[3] = face;
  pixel[4] = pixel[5] = pixel[6] = dark;
  pixel += SCREEN_WIDTH;
  pixel[2] = pixel[3] = pixel[4] = pixel[5] = dark;
}

void draw_eyes(int x, int y) {
  unsigned char *middle = SCREEN + (FIELD_TOP + y + 3) * SCREEN_WIDTH + x + 3;
  // One eye on each side of the direction of travel.
  int ahead = facing_x + facing_y * SCREEN_WIDTH, side = facing_y + facing_x * SCREEN_WIDTH;
  unsigned char *left_eye = middle + ahead + side * 2, *right_eye = middle + ahead - side * 2;
  left_eye[0] = right_eye[0] = TEXT;
  left_eye[ahead] = right_eye[ahead] = crashed ? TEXT : BLACK;
}

void draw_square(int column, int row) {
  draw_tile(column, row);
  int kind = FIELD[row][column];
  if (kind == SEED) draw_rings(column, row, WORM_SEED);
  if (kind == HOLE) draw_rings(column, row, WORM_HOLE);
}

void draw_worm(void) {
  for (int i = 0; i <= worm_length; i++) {
    // Balls that have gone down the hole are all in one square; wipe it once.
    if (i == worm_length || BODY[i].x != BODY[i + 1].x || BODY[i].y != BODY[i + 1].y) draw_square(BODY[i].x, BODY[i].y);
  }
  int slide = glide * TILE / step_ticks;
  for (int i = worm_length - 1; i >= 0; i--) {
    struct square *to = &BODY[i], *from = &BODY[i + 1];
    if (FIELD[from->y][from->x] == HOLE) continue;  // already gone down
    int x = from->x * TILE + (to->x - from->x) * slide;
    int y = from->y * TILE + (to->y - from->y) * slide;
    int band = i < 31 ? i : 31;
    draw_ball(x, y, i == bulge ? WORM_LUMP : WORM_BODY + band * 3);  // a seed glows on its way down
    if (i == 0) draw_eyes(x, y);
  }
}

void place_seed(int kind) {
  for (;;) {
    int column = 1 + random_below(FIELD_COLUMNS - 2), row = 1 + random_below(FIELD_ROWS - 2);
    int taken = FIELD[row][column] != SOIL;
    for (int i = 0; i <= worm_length; i++) if (BODY[i].x == column && BODY[i].y == row) taken = 1;
    // A hole must not open right in front of a rock.
    if (kind == HOLE && FIELD[row][column - 1] + FIELD[row][column + 1] + FIELD[row - 1][column] + FIELD[row + 1][column]) taken = 1;
    if (taken) continue;
    FIELD[row][column] = kind;
    draw_square(column, row);
    return;
  }
}

void draw_worm_status(void) {
  fill_rect(0, 0, SCREEN_WIDTH, FIELD_TOP, PANEL);
  int x = draw_text(3, 1, "WORM", WORM_BODY + 2);
  x = draw_text(x + 8, 1, "LAYER ", LABEL);
  draw_text(x, 1, format_number(layer + 1), TEXT);
  x = draw_text(76, 1, "SCORE ", LABEL);
  draw_text(x, 1, format_number(worm_score), TEXT);
  for (int i = 0; i < SEEDS_NEEDED; i++) fill_rect(126 + i * 6, 2, 4, 4, i < seeds_eaten ? WORM_SEED : WORM_ROCK);
}

void set_worm_palette(void) {
  const int *colors = layer_colors[layer & 3];
  set_shared_colors();
  set_ramp(WORM_SOIL, 4, mix(0x08060C, colors[0], 140), colors[0]);
  set_color(WORM_SOIL + 1, mix(0x08060C, colors[0], 155));
  set_ramp(WORM_ROCK, 4, mix(0x08060C, colors[1], 80), colors[1]);
  set_ramp(WORM_SEED, 4, 0xFFFFE0, 0x50C020);
  set_ramp(WORM_LUMP, 3, 0x7A9020, 0xFFFFB0);
  set_ramp(WORM_HOLE, 4, 0x000000, 0xFFFFFF);
  for (int band = 0; band < 32; band++) {
    int color = mix(colors[2], mix(colors[2], 0x40209A, 170), band * 8);
    if (band & 1) color = mix(color, 0xFFFFFF, 70);
    set_color(WORM_BODY + band * 3, mix(color, 0x180820, 130));
    set_color(WORM_BODY + band * 3 + 1, color);
    set_color(WORM_BODY + band * 3 + 2, mix(color, 0xFFFFFF, 110));
  }
}

// Seeds pulse and holes turn, by palette.
void animate_worm_colors(void) {
  int glow = 128 + (sine(frame_now * 80) >> 7);
  PALETTE[WORM_SEED + 1] = mix(0xFFFF90, 0xB0F040, glow);
  PALETTE[WORM_SEED + 2] = mix(0xE0F050, 0x60C020, glow);
  PALETTE[WORM_SEED + 3] = mix(0x90B828, 0x306010, glow);
  for (int ring = 1; ring < 4; ring++) PALETTE[WORM_HOLE + ring] = mix(0x100818, 0x9A7CFF, 128 + (sine(frame_now * 64 + ring * 1000) >> 7));
}

void make_layer(void) {
  set_brightness(0);
  set_worm_palette();
  for (int row = 0; row < FIELD_ROWS; row++) {
    for (int column = 0; column < FIELD_COLUMNS; column++) {
      int edge = row == 0 || column == 0 || row == FIELD_ROWS - 1 || column == FIELD_COLUMNS - 1;
      FIELD[row][column] = edge ? ROCK : SOIL;
    }
  }
  // Deeper layers have more rocks, in short walls that leave the way round open.
  int walls = layer > 9 ? 9 : layer;
  for (int i = 0; i < walls; i++) {
    int column = 3 + random_below(FIELD_COLUMNS - 8), row = 3 + random_below(FIELD_ROWS - 6), across = random_bits() & 1;
    if (row >= 6 && row <= 7) continue;  // the worm starts here
    for (int j = 0; j < 3; j++) FIELD[across ? row : row > 7 ? 9 + j : 2 + j][across ? column + j : column] = ROCK;
  }
  for (int i = 0; i <= LONGEST; i++) {
    BODY[i].x = 2;
    BODY[i].y = 6;
  }
  facing_x = 1;
  facing_y = turns_waiting = glide = leaving = seeds_eaten = crashed = 0;
  bulge = -1;
  step_ticks = layer > 5 ? 5 : 9 - (layer >> 1) - (layer > 2);
  for (int row = 0; row < FIELD_ROWS; row++) {
    for (int column = 0; column < FIELD_COLUMNS; column++) draw_tile(column, row);
  }
  place_seed(SEED);
  draw_worm_status();
  BODY[0].x = 3;
  draw_worm();
  fade_in();
}

void new_worm_game(void) {
  layer = worm_score = 0;
  worm_length = 4;
  growing = 0;
  make_layer();
}

// Remembers up to two turns, so quick corners are never lost.
void read_turns(void) {
  int turn = keys_pressed & (KEY_LEFT | KEY_RIGHT | KEY_UP | KEY_DOWN);
  if (turn && turns_waiting < 2) turn_queue[turns_waiting++] = turn;
}

void take_turn(void) {
  if (!turns_waiting) return;
  int turn = turn_queue[0];
  turn_queue[0] = turn_queue[1];
  turns_waiting--;
  int turn_x = turn & KEY_LEFT ? -1 : turn & KEY_RIGHT ? 1 : 0;
  int turn_y = turn_x ? 0 : turn & KEY_UP ? -1 : 1;
  if (turn_x == -facing_x && turn_y == -facing_y) return;  // no turning back on yourself
  facing_x = turn_x;
  facing_y = turn_y;
}

int hits_body(int column, int row) {
  for (int i = 0; i < worm_length - 1; i++) if (BODY[i].x == column && BODY[i].y == row) return 1;
  return 0;
}

// The head has arrived in a square: decide where everything goes next.
void step_worm(void) {
  struct square *head = &BODY[0];
  int column = head->x, row = head->y;
  if (!leaving) {
    take_turn();
    column += facing_x;
    row += facing_y;
    if (FIELD[row][column] == ROCK || hits_body(column, row)) {
      crashed = 1;
      if (worm_score > worm_best) worm_best = worm_score;
      return;
    }
  }
  if (growing && worm_length < LONGEST - 1) {
    worm_length++;
    growing--;
  }
  draw_square(BODY[worm_length].x, BODY[worm_length].y);
  for (int i = worm_length; i > 0; i--) {
    BODY[i].x = BODY[i - 1].x;
    BODY[i].y = BODY[i - 1].y;
  }
  head->x = column;
  head->y = row;
  if (bulge >= 0 && ++bulge >= worm_length) bulge = -1;
  if (leaving) {
    leaving++;
    return;
  }
  if (FIELD[row][column] == HOLE) leaving = 1;
  if (FIELD[row][column] != SEED) return;
  FIELD[row][column] = SOIL;
  growing += 3;
  bulge = 0;
  worm_score += 10 * (layer + 1);
  seeds_eaten++;
  place_seed(seeds_eaten == SEEDS_NEEDED ? HOLE : SEED);
  draw_worm_status();
}

void step_crash(void) {
  crashed++;
  // The colour drains out of the worm from the head down.
  int band = (crashed >> 1) - 4;
  if (band >= 0 && band < 32) {
    for (int shade = 0; shade < 3; shade++) set_color(WORM_BODY + band * 3 + shade, 0x30303A + shade * 0x282830);
  }
  if (crashed == 50) {
    draw_panel(44, 46, 72, 36);
    draw_centered(80, 51, "GAME OVER", TEXT);
    int x = draw_text(60, 61, "BEST ", LABEL);
    draw_text(x, 61, format_number(worm_best), TEXT);
    draw_centered(80, 72, "A: AGAIN", LABEL);
  }
  if (crashed > 50 && keys_pressed & (KEY_A | KEY_START)) new_worm_game();
}

void run_worm(void) {
  new_worm_game();
  while (!quit) {
    int ticks = next_frame();
    animate_worm_colors();
    if (crashed) {
      if (crashed == 1) draw_worm();
      step_crash();
      continue;
    }
    read_turns();
    glide += ticks;
    if (glide >= step_ticks) {
      glide = 0;
      step_worm();
    }
    draw_worm();
    if (leaving <= worm_length + 1) continue;
    fade_out();
    layer++;
    make_layer();
  }
}
