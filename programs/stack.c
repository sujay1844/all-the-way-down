// stack.c: STACK. Seven kinds of four-cell pieces fall into a well; full rows vanish.
// Drawing is incremental: each frame decides how every cell should look, then repaints only
// the cells whose look changed. That is what keeps it at 60 frames a second.

enum { WELL_COLUMNS = 10, WELL_ROWS = 22, HIDDEN_ROWS = 2, WELL_X = 50, CELL_SIZE = 6 };
enum { PIECE_KINDS = 7, PIECE_O = 2, GREY = 8, SPARKS = 48, CLEAR_TICKS = 20 };

// Palette layout.
enum {
  STACK_TITLE = 8,        // 7 rows of the logo
  STACK_BLOCKS = 16,      // four shades per piece kind: dark, face, light, glint
  STACK_GHOST = 56,       // one per piece kind
  STACK_WELL = 64,        // the empty well, a gradient of 20 rows
  STACK_GRID = 84,        // the dots between empty cells
  STACK_TRAIL = 104,      // four strengths of the streak behind a dropped piece
  STACK_FLASH = 108,
  STACK_BACKDROP = 128    // 64 colours that rotate behind the panels
};

// How a cell can look: 0 empty, 1..8 a block, then the ghost, trail and flash.
enum { LOOK_GHOST = 16, LOOK_TRAIL = 32, LOOK_FLASH = 40, LOOK_UNKNOWN = 255 };

// Each shape is a 4x4 grid of bits, lowest bit top left, one per quarter turn.
const unsigned short piece_shapes[8][4] = {
  {0, 0, 0, 0},
  {0x00F0, 0x4444, 0x0F00, 0x2222},
  {0x0066, 0x0066, 0x0066, 0x0066},
  {0x0072, 0x0262, 0x0270, 0x0232},
  {0x0071, 0x0226, 0x0470, 0x0322},
  {0x0074, 0x0622, 0x0170, 0x0223},
  {0x0036, 0x0462, 0x0360, 0x0231},
  {0x0063, 0x0264, 0x0630, 0x0132}
};

// If a turned piece does not fit it tries to slide: {x, y} nudges, for each turn it starts from.
const signed char kicks[4][10] = {
  {0, 0, -1, 0, -1, -1, 0, 2, -1, 2}, {0, 0, 1, 0, 1, 1, 0, -2, 1, -2},
  {0, 0, 1, 0, 1, -1, 0, 2, 1, 2}, {0, 0, -1, 0, -1, 1, 0, -2, -1, -2}
};
const signed char long_kicks[4][10] = {
  {0, 0, -2, 0, 1, 0, -2, 1, 1, -2}, {0, 0, -1, 0, 2, 0, -1, -2, 2, 1},
  {0, 0, 2, 0, -1, 0, 2, -1, -1, 2}, {0, 0, 1, 0, -2, 0, 1, 2, -2, -1}
};

const int block_colors[9] = {
  0, 0x2FC4D6, 0xF2B632, 0xA45EE5, 0x3F74E8, 0xF07A35, 0x5CC654, 0xE84A6A, 0x6A6F86
};
const unsigned char fall_ticks[16] = {48, 40, 33, 27, 22, 17, 13, 10, 8, 6, 5, 4, 3, 2, 2, 1};
const unsigned short clear_score[5] = {0, 100, 300, 500, 800};
const char clear_names[5][8] = {"", "SINGLE", "DOUBLE", "TRIPLE", "QUAD!"};
const int level_colors[8][2] = {  // backdrop, and the glow at the bottom of the well
  {0x1D2C5E, 0x1E3A6E}, {0x3B2160, 0x47286F}, {0x14474F, 0x14535A}, {0x5A2140, 0x662848},
  {0x23481F, 0x24552F}, {0x5B3418, 0x6A3C20}, {0x2A2A78, 0x34349A}, {0x60181C, 0x7A2020}
};


unsigned char well[WELL_ROWS][WELL_COLUMNS];  // the kind of block in each cell, 0 for none
int row_bits[WELL_ROWS + 4];                  // the same as bits, with solid walls and floor

// These live in the shared workspace, 220 bytes each, with the sparks behind them.
#define TRAIL  ((unsigned char (*)[WELL_COLUMNS])workspace)          // fading streaks
#define WANTED ((unsigned char (*)[WELL_COLUMNS])(workspace + 220))  // how each cell should look
#define SHOWN  ((unsigned char (*)[WELL_COLUMNS])(workspace + 440))  // how it looks on screen now
#define SPARK_POOL ((struct spark *)(workspace + 660))

// row_bits keeps column 0 at bit 4; every bit outside the ten columns is wall.
enum { WALL_BITS = ~(1023 << 4), FULL_ROW = -1 };

int piece, piece_turn, piece_x, piece_y;
int held_piece, hold_used;
unsigned char next_pieces[14];  // the upcoming pieces, dealt a shuffled bag of seven at a time
int next_count;

int score, best_score, lines, level, combo;
int fall_timer, lock_timer, lock_moves, shift_timer;
int clearing_rows, clear_timer;  // one bit per full row while they vanish
int game_over, over_timer, paused, demo;
int message_timer, backdrop_scroll;

struct spark { int x, y, speed_x, speed_y, color, life; };
int next_spark;

// ---------------------------------------------------------------- rules

int fits(int kind, int turn, int x, int y) {
  for (int shape = piece_shapes[kind][turn]; shape; shape >>= 4) {
    int solid = y < 0 ? WALL_BITS : row_bits[y];
    if ((shape & 15) << (x + 4) & solid) return 0;
    y++;
  }
  return 1;
}

int landing_row(int kind, int turn, int x, int y) {
  while (fits(kind, turn, x, y + 1)) y++;
  return y;
}

void deal_bag(void) {
  for (int i = 0; i < PIECE_KINDS; i++) {
    int j = random_below(i + 1);
    next_pieces[next_count + i] = next_pieces[next_count + j];
    next_pieces[next_count + j] = i + 1;
  }
  next_count += PIECE_KINDS;
}

int take_next_piece(void) {
  int kind = next_pieces[0];
  next_count--;
  for (int i = 0; i < next_count; i++) next_pieces[i] = next_pieces[i + 1];
  if (next_count < PIECE_KINDS) deal_bag();
  return kind;
}

// One lamp per cleared line on the way to the next level.
void draw_progress(void) {
  int done = lines - level * 10;
  fill_rect(5, 105, 38, 10, PANEL);
  for (int i = 0; i < 10; i++)
    fill_rect(7 + i * 3 + (i >= 5 ? 4 : 0), 108, 2, 4, i < done ? BRIGHT : EDGE_DARK);
}

void draw_stack_message(const char *text) {
  fill_rect(5, 105, 38, 10, PANEL);
  draw_centered(24, 108, text, BRIGHT);
  message_timer = 90;
}

void draw_preview(int x, int y, int kind, int color) {
  fill_rect(x, y, 28, 13, PANEL);
  if (kind == 0) return;
  // Centre the 2, 3 or 4 cell wide shapes.
  int left = x + (kind == 1 ? 2 : kind == PIECE_O ? 2 : 5);
  int top = y + (kind == 1 ? -3 : 0);
  int base = STACK_BLOCKS + color * 4;
  for (int cell = 0; cell < 8; cell++) {
    if (!(piece_shapes[kind][0] >> cell & 1)) continue;
    int cell_x = left + (cell & 3) * CELL_SIZE, cell_y = top + (cell >> 2) * CELL_SIZE;
    fill_rect(cell_x, cell_y, CELL_SIZE, CELL_SIZE, base);
    fill_rect(cell_x, cell_y, CELL_SIZE - 1, CELL_SIZE - 1, base + 2);
    fill_rect(cell_x + 1, cell_y + 1, CELL_SIZE - 2, CELL_SIZE - 2, base + 1);
  }
}

void draw_held(void) {
  draw_preview(10, 18, held_piece, hold_used ? GREY : held_piece);
}

void draw_next(void) {
  for (int i = 0; i < 3; i++) draw_preview(122, 18 + i * 17, next_pieces[i], next_pieces[i]);
}

void draw_value(int y, int value) {
  fill_rect(6, y, 36, 7, PANEL);
  char *digits = format_number(value);
  draw_text(41 - text_width(digits), y + 1, digits, TEXT);
}

void draw_score(void) {
  draw_value(51, score);
  draw_value(70, level + 1);
  draw_value(89, lines);
}

void begin_piece(int kind) {
  piece = kind;
  piece_turn = 0;
  piece_x = 3;
  piece_y = kind == 1 ? 0 : 1;
  fall_timer = fall_ticks[level > 15 ? 15 : level];
  lock_timer = lock_moves = 0;
  if (fits(piece, 0, piece_x, piece_y)) return;
  game_over = 1;
  over_timer = 0;
  if (!demo && score > best_score) best_score = score;
}

void spawn_piece(void) {
  begin_piece(take_next_piece());
  if (hold_used) {
    hold_used = 0;
    draw_held();
  }
  draw_next();
}

void hold_piece(void) {
  if (hold_used) return;
  int kind = held_piece;
  held_piece = piece;
  if (kind == 0) {
    kind = take_next_piece();
    draw_next();
  }
  begin_piece(kind);
  hold_used = 1;
  draw_held();
}

void add_spark(int x, int y, int speed_x, int speed_y, int color) {
  struct spark *spark = &SPARK_POOL[next_spark];
  next_spark = next_spark == SPARKS - 1 ? 0 : next_spark + 1;
  spark->x = x << 8;
  spark->y = y << 8;
  spark->speed_x = speed_x;
  spark->speed_y = speed_y;
  spark->color = color;
  spark->life = 20 + (random_bits() & 31);
}

// Fixes the piece in place, then looks for full rows.
void lock_piece(void) {
  int shape = piece_shapes[piece][piece_turn];
  for (int cell = 0; cell < 16; cell++) {
    if (!(shape >> cell & 1)) continue;
    int row = piece_y + (cell >> 2), column = piece_x + (cell & 3);
    if (row < 0) continue;
    well[row][column] = piece;
    row_bits[row] |= 16 << column;
  }
  piece = 0;
  int cleared = 0;
  for (int row = 0; row < WELL_ROWS; row++) {
    if (row_bits[row] != FULL_ROW) continue;
    clearing_rows |= 1 << row;
    cleared++;
    for (int column = 0; column < WELL_COLUMNS; column++) {
      if (row < HIDDEN_ROWS) continue;
      add_spark(column * CELL_SIZE + 2, (row - HIDDEN_ROWS) * CELL_SIZE + 2,
                (column * 2 - 9) * 24 + random_below(128) - 64, -100 - random_below(300),
                STACK_BLOCKS + well[row][column] * 4 + 2);
    }
  }
  if (cleared == 0) {
    combo = 0;
    spawn_piece();
    return;
  }
  clear_timer = CLEAR_TICKS;
  score += (clear_score[cleared] + combo * 50) * (level + 1);
  combo++;
  lines += cleared;
  draw_stack_message(clear_names[cleared]);
}

void set_level_colors(void) {
  const int *colors = level_colors[level & 7];
  set_ramp(STACK_WELL, 20, 0x080914, mix(0x080914, colors[1], 150));
  set_ramp(STACK_GRID, 20, 0x14172A, mix(0x20243C, colors[1], 200));
  set_ramp(STACK_TRAIL, 4, mix(0x080914, colors[1], 200), 0x7F93C8);
  for (int i = 0; i < 32; i++) {
    int color = mix(mix(0, colors[0], 90), colors[0], i * 8);
    palette_full[STACK_BACKDROP + i] = color;
    palette_full[STACK_BACKDROP + 63 - i] = color;
  }
}

// The vanished rows are gone: everything above them falls.
void drop_rows(void) {
  int to = WELL_ROWS - 1;
  for (int from = WELL_ROWS - 1; from >= 0; from--) {
    if (clearing_rows >> from & 1) continue;
    for (int column = 0; column < WELL_COLUMNS; column++) well[to][column] = well[from][column];
    row_bits[to--] = row_bits[from];
  }
  for (; to >= 0; to--) {
    for (int column = 0; column < WELL_COLUMNS; column++) well[to][column] = 0;
    row_bits[to] = WALL_BITS;
  }
  clearing_rows = 0;
  if (lines >= (level + 1) * 10) {
    level++;
    set_level_colors();
    draw_stack_message("LEVEL UP");
  }
  draw_score();
}

int try_move(int turn, int x, int y) {
  if (!fits(piece, turn, x, y)) return 0;
  piece_turn = turn;
  piece_x = x;
  piece_y = y;
  // Moving a landed piece gives it more time, up to a point.
  if (lock_timer && lock_moves < 15) {
    lock_timer = 0;
    lock_moves++;
  }
  return 1;
}

void turn_piece(void) {
  if (piece == PIECE_O) return;
  const signed char *kick = piece == 1 ? long_kicks[piece_turn] : kicks[piece_turn];
  for (int i = 0; i < 5; i++) {
    if (try_move((piece_turn + 1) & 3, piece_x + kick[0], piece_y + kick[1])) return;
    kick += 2;
  }
}

void hard_drop(void) {
  int shape = piece_shapes[piece][piece_turn];
  int target = landing_row(piece, piece_turn, piece_x, piece_y);
  score += (target - piece_y) * 2;
  for (int column = 0; column < 4; column++) {
    if (!(shape & 0x1111 << column)) continue;
    int strength = 7;
    for (int row = target; row >= piece_y && row >= 0; row--) TRAIL[row][piece_x + column] = strength + ((row - piece_y) >> 1);
    add_spark((piece_x + column) * CELL_SIZE + 2, (target + 1) * CELL_SIZE, random_below(400) - 200, -120, TEXT);
  }
  piece_y = target;
  lock_piece();
  draw_score();
}

// One tick of play. held and pressed are key bits, from the player or from the demo.
void step_piece(int held, int pressed) {
  if (pressed & KEY_B) {
    hold_piece();
    return;
  }
  if (pressed & KEY_A) turn_piece();

  // A held direction moves once, waits, then repeats quickly.
  int direction = held & KEY_LEFT ? -1 : held & KEY_RIGHT ? 1 : 0;
  if (pressed & (KEY_LEFT | KEY_RIGHT)) shift_timer = 0;
  if (direction && --shift_timer <= 0) {
    try_move(piece_turn, piece_x + direction, piece_y);
    shift_timer = pressed & (KEY_LEFT | KEY_RIGHT) ? 10 : 2;
  }
  if (pressed & KEY_UP) {
    hard_drop();
    return;
  }

  if (!fits(piece, piece_turn, piece_x, piece_y + 1)) {
    if (++lock_timer > 30) lock_piece();
    return;
  }
  int speed = fall_ticks[level > 15 ? 15 : level];
  if (held & KEY_DOWN && fall_timer > 2) fall_timer = 2;
  if (--fall_timer > 0) return;
  piece_y++;
  fall_timer = speed;
  if (held & KEY_DOWN) score++;
}

// ---------------------------------------------------------------- the demo player
// It tries every place the current piece (or the one it could swap for) can land, a few per
// tick, and scores the pile each would leave. Then it presses the same keys you would.

int plan_option, plan_turn, plan_x;  // the placement being looked at
int best_option, best_turn, best_x, best_value;
int demo_wait;

int count_bits(int bits) {  // for up to ten bits
  bits -= bits >> 1 & 0x155;
  bits = (bits & 0x333) + (bits >> 2 & 0x333);
  return (bits + (bits >> 4) + (bits >> 8)) & 15;
}

int judge_placement(int kind, int turn, int x) {
  int y = landing_row(kind, turn, x, 0);
  int shape = piece_shapes[kind][turn];
  int covered = 0, height = 0, holes = 0, bumps = 0, full = 0;
  for (int row = 0; row < WELL_ROWS; row++) {
    int cells = row_bits[row];
    if (row >= y && row < y + 4) cells |= (shape >> (row - y) * 4 & 15) << (x + 4);
    if (cells == FULL_ROW) {
      full++;
      continue;
    }
    cells = cells >> 4 & 1023;
    if (!(cells | covered)) continue;
    holes += count_bits(covered & ~cells);
    covered |= cells;
    height += count_bits(covered);
    bumps += count_bits((covered ^ covered >> 1) & 511);
  }
  // While the pile is low, keep the right-hand column open and wait for a clear of four.
  int tower = 0;
  if (height < 85 && full < 4) tower = full * 650 + (covered >> 9) * 600;
  if (full == 4) full = 20;
  return full * 76 - height * 51 - holes * 200 - bumps * 18 - tower;
}

void demo_begin_plan(void) {
  plan_option = plan_turn = 0;
  plan_x = -2;
  best_value = -1000000;
  demo_wait = 8;
}

int demo_keys(void) {
  for (int tries = 3; plan_option < 2 && tries > 0; tries--) {
    int kind = plan_option == 0 ? piece : held_piece ? held_piece : next_pieces[0];
    if (fits(kind, plan_turn, plan_x, 0)) {
      int value = judge_placement(kind, plan_turn, plan_x) - plan_option * 60;
      if (value > best_value) {
        best_value = value;
        best_option = plan_option;
        best_turn = plan_turn;
        best_x = plan_x;
      }
    }
    if (++plan_x < WELL_COLUMNS) continue;
    plan_x = -2;
    if (++plan_turn < (kind == PIECE_O ? 1 : 4)) continue;
    plan_turn = 0;
    plan_option += hold_used ? 2 : 1;
  }
  if (plan_option < 2 || --demo_wait > 0) return 0;
  demo_wait = (level > 6 ? 2 : 4) + random_below(3);
  if (best_option) return KEY_B;
  if (piece_turn != best_turn) return KEY_A;
  if (piece_x > best_x) return KEY_LEFT;
  if (piece_x < best_x) return KEY_RIGHT;
  return random_bits() & 3 ? KEY_UP : KEY_DOWN;
}

// ---------------------------------------------------------------- drawing

void draw_cell(int row, int column, int look) {
  unsigned char *pixel = SCREEN + WELL_X + row * (CELL_SIZE * SCREEN_WIDTH) + column * CELL_SIZE;
  if (look >= 1 && look <= GREY) {
    int dark = STACK_BLOCKS + look * 4, face = dark + 1, light = dark + 2;
    pixel[0] = pixel[1] = pixel[2] = pixel[3] = pixel[4] = light;
    pixel[5] = dark;
    pixel += SCREEN_WIDTH;
    pixel[0] = light;
    pixel[1] = dark + 3;
    pixel[2] = pixel[3] = pixel[4] = face;
    pixel[5] = dark;
    pixel += SCREEN_WIDTH;
    for (int line = 0; line < 3; line++) {
      pixel[0] = light;
      pixel[1] = pixel[2] = pixel[3] = pixel[4] = face;
      pixel[5] = dark;
      pixel += SCREEN_WIDTH;
    }
    pixel[0] = pixel[1] = pixel[2] = pixel[3] = pixel[4] = pixel[5] = dark;
    return;
  }
  int inside = STACK_WELL + row, edge = inside;
  if (look >= LOOK_FLASH) inside = edge = STACK_FLASH;
  else if (look >= LOOK_TRAIL) inside = edge = STACK_TRAIL + look - LOOK_TRAIL;
  else if (look >= LOOK_GHOST) edge = STACK_GHOST + look - LOOK_GHOST;
  pixel[0] = pixel[1] = pixel[2] = pixel[3] = pixel[4] = pixel[5] = edge;
  if (look == 0) pixel[0] = STACK_GRID + row;
  pixel += SCREEN_WIDTH;
  for (int line = 0; line < 4; line++) {
    pixel[0] = edge;
    pixel[1] = pixel[2] = pixel[3] = pixel[4] = inside;
    pixel[5] = edge;
    pixel += SCREEN_WIDTH;
  }
  pixel[0] = pixel[1] = pixel[2] = pixel[3] = pixel[4] = pixel[5] = edge;
}

void stamp_piece(int y, int look) {
  int shape = piece_shapes[piece][piece_turn];
  for (int cell = 0; cell < 16; cell++) {
    if (shape >> cell & 1 && y + (cell >> 2) >= 0) WANTED[y + (cell >> 2)][piece_x + (cell & 3)] = look;
  }
}

void draw_well(void) {
  for (int row = HIDDEN_ROWS; row < WELL_ROWS; row++) {
    int vanishing = clearing_rows >> row & 1;
    for (int column = 0; column < WELL_COLUMNS; column++) {
      int look = well[row][column];
      int streak = TRAIL[row][column];
      if (streak) TRAIL[row][column] = streak - 1;
      if (look == 0 && streak) look = LOOK_TRAIL + (streak >= 16 ? 3 : streak >> 2);
      if (vanishing) {
        // Flash, then open up from the middle outwards.
        int from_middle = absolute(column * 2 - 9) >> 1;
        look = clear_timer > 14 - from_middle * 2 ? LOOK_FLASH : 0;
      }
      WANTED[row][column] = look;
    }
  }
  if (piece) {
    stamp_piece(landing_row(piece, piece_turn, piece_x, piece_y), LOOK_GHOST + piece);
    stamp_piece(piece_y, piece);
  }
  for (int row = HIDDEN_ROWS; row < WELL_ROWS; row++) {
    for (int column = 0; column < WELL_COLUMNS; column++) {
      int look = WANTED[row][column];
      if (SHOWN[row][column] == look) continue;
      SHOWN[row][column] = look;
      draw_cell(row - HIDDEN_ROWS, column, look);
    }
  }
}

// Sparks are painted over the cells; the cell under each one is marked for repainting.
void draw_sparks(void) {
  for (int i = 0; i < SPARKS; i++) {
    struct spark *spark = &SPARK_POOL[i];
    if (spark->life == 0) continue;
    spark->life--;
    spark->x += spark->speed_x;
    spark->y += spark->speed_y;
    spark->speed_y += 22;
    int x = spark->x >> 8 & ~1, y = spark->y >> 8 & ~1;
    if (x < 0 || x >= WELL_COLUMNS * CELL_SIZE || y >= SCREEN_HEIGHT) {
      spark->life = 0;
      continue;
    }
    if (y < 0) continue;
    int column = x * 43 >> 8, row = y * 43 >> 8;  // divided by six
    SHOWN[row + HIDDEN_ROWS][column] = LOOK_UNKNOWN;
    unsigned char *pixel = SCREEN + y * SCREEN_WIDTH + WELL_X + x;
    pixel[0] = pixel[1] = pixel[SCREEN_WIDTH] = pixel[SCREEN_WIDTH + 1] = spark->color;
  }
}

void redraw_well(void) {
  for (int row = 0; row < WELL_ROWS; row++) {
    for (int column = 0; column < WELL_COLUMNS; column++) SHOWN[row][column] = LOOK_UNKNOWN;
  }
}

void draw_box(int x, int y, int width, int height, const char *label) {
  draw_panel(x, y, width, height);
  draw_centered(x + (width >> 1), y + 3, label, LABEL);
}

void draw_backdrop(void) {
  unsigned char wave[SCREEN_WIDTH];
  for (int x = 0; x < SCREEN_WIDTH; x++) wave[x] = (sine(x * 52) >> 10) + (sine(x * 23 + 700) >> 10) + x;
  for (int y = 0; y < SCREEN_HEIGHT; y++) {
    int shift = (sine(y * 61 + 500) >> 10) + (y >> 1);
    unsigned char *pixel = SCREEN + y * SCREEN_WIDTH;
    for (int x = 0; x < SCREEN_WIDTH; x++) pixel[x] = STACK_BACKDROP + ((wave[x] + shift) & 63);
  }
}

void draw_stack_screen(void) {
  set_level_colors();
  draw_backdrop();
  fill_rect(WELL_X - 2, 0, 1, SCREEN_HEIGHT, EDGE);
  fill_rect(WELL_X - 1, 0, 1, SCREEN_HEIGHT, EDGE_DARK);
  fill_rect(WELL_X + 60, 0, 1, SCREEN_HEIGHT, EDGE_DARK);
  fill_rect(WELL_X + 61, 0, 1, SCREEN_HEIGHT, EDGE);
  draw_box(4, 4, 40, 32, "HOLD");
  draw_box(4, 41, 40, 18, "SCORE");
  draw_box(4, 60, 40, 18, "LEVEL");
  draw_box(4, 79, 40, 18, "LINES");
  draw_box(4, 104, 40, 12, "");
  draw_box(116, 4, 40, 68, "NEXT");
  draw_large_text(121, 78, "STACK", 1, STACK_TITLE, 1);
  redraw_well();
}

// The corner under the logo: the best score, or an invitation to take over from the demo.
void draw_corner(void) {
  if (demo) {
    int blink = frame_now & 32 ? LABEL : BRIGHT;
    draw_centered(136, 92, "DEMO", TEXT);
    draw_centered(136, 102, "PRESS ANY", blink);
    draw_centered(136, 109, "KEY TO PLAY", blink);
    return;
  }
  draw_centered(136, 92, "BEST", LABEL);
  draw_centered(136, 100, format_number(best_score), TEXT);
}

void draw_notice(const char *title, const char *hint) {
  draw_panel(WELL_X + 2, 46, 56, 28);
  draw_centered(WELL_X + 30, 52, title, TEXT);
  draw_centered(WELL_X + 30, 63, hint, LABEL);
}

void set_stack_palette(void) {
  set_shared_colors();
  set_color(STACK_FLASH, 0xFFFFFF);
  set_ramp(STACK_TITLE, 7, 0xFFF0B8, 0xFF6F7D);
  for (int kind = 1; kind <= GREY; kind++) {
    int color = block_colors[kind];
    set_color(STACK_BLOCKS + kind * 4, mix(color, 0x0A0820, 130));
    set_color(STACK_BLOCKS + kind * 4 + 1, color);
    set_color(STACK_BLOCKS + kind * 4 + 2, mix(color, 0xFFFFFF, 90));
    set_color(STACK_BLOCKS + kind * 4 + 3, mix(color, 0xFFFFFF, 190));
    set_color(STACK_GHOST + kind, mix(color, 0x0B0D1A, 130));
  }
}

void rotate_backdrop(void) {
  backdrop_scroll++;
  if (backdrop_scroll & 3) return;
  int offset = backdrop_scroll >> 2;
  for (int i = 0; i < 64; i++) PALETTE[STACK_BACKDROP + i] = palette_full[STACK_BACKDROP + ((i + offset) & 63)];
}

// ---------------------------------------------------------------- the game

void new_stack_game(int as_demo) {
  demo = as_demo;
  for (int row = 0; row < WELL_ROWS + 4; row++) row_bits[row] = row < WELL_ROWS ? WALL_BITS : FULL_ROW;
  for (int row = 0; row < WELL_ROWS; row++) {
    for (int column = 0; column < WELL_COLUMNS; column++) well[row][column] = TRAIL[row][column] = 0;
  }
  for (int i = 0; i < SPARKS; i++) SPARK_POOL[i].life = 0;
  score = lines = combo = held_piece = hold_used = clearing_rows = clear_timer = 0;
  game_over = paused = next_count = message_timer = 0;
  level = as_demo ? 2 : 0;
  lines = level * 10;
  deal_bag();
  deal_bag();
  draw_stack_screen();
  draw_corner();
  draw_progress();
  draw_score();
  spawn_piece();
  demo_begin_plan();
}

// The well fills with grey from the bottom, then the verdict appears.
void step_game_over(void) {
  over_timer++;
  int row = WELL_ROWS - 1 - (over_timer >> 1);
  if (row >= HIDDEN_ROWS) {
    for (int column = 0; column < WELL_COLUMNS; column++) if (well[row][column]) well[row][column] = GREY;
  }
  piece = 0;
  draw_well();
  draw_sparks();
  if (over_timer == 45) draw_notice("GAME OVER", demo ? "" : "A: AGAIN");
  if (over_timer < 45) return;
  if (demo ? over_timer > 180 : over_timer > 900) new_stack_game(1);
  else if (keys_pressed & (KEY_A | KEY_START)) new_stack_game(0);
}

void step_stack(void) {
  int held = keys_held, pressed = keys_pressed;
  if (pressed & KEY_START) {
    paused = !paused;
    if (paused) draw_notice("PAUSED", "HOLD: MENU");
    else redraw_well();
  }
  if (paused) return;
  if (demo) {
    int planned = best_option;
    held = pressed = piece ? demo_keys() : 0;
    // Swapping or landing means there is a new piece to think about.
    if (pressed & (KEY_B | KEY_UP | KEY_DOWN)) demo_begin_plan();
    if (pressed & KEY_B) best_option = planned;
  }
  if (clear_timer) {
    if (--clear_timer == 0) {
      drop_rows();
      spawn_piece();
    }
  } else {
    step_piece(held, pressed);
  }
  draw_well();
  draw_sparks();
  if (message_timer && --message_timer == 0) draw_progress();
}

void run_stack(int as_demo) {
  set_brightness(0);
  set_stack_palette();
  new_stack_game(as_demo);
  draw_well();
  fade_in();
  while (!quit) {
    next_frame();
    rotate_backdrop();
    if (demo && (frame_now & 31) == 0) draw_corner();
    if (demo && keys_pressed) new_stack_game(0);
    else if (game_over) step_game_over();
    else step_stack();
  }
}
