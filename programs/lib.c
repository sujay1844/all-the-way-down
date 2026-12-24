// lib.c: everything the programs share. There is no operating system below this, only the machine:
// writing a byte to SCREEN lights a pixel, writing a word to PALETTE changes a colour.

#define KEYS    (*(volatile int *)0x10000)
#define FRAME   (*(volatile int *)0x10004)
#define CYCLE   (*(volatile int *)0x10008)
#define TONE    (*(volatile int *)0x10010)
#define SCREEN  ((unsigned char *)0xB000)
#define PALETTE ((int *)0xFB00)

enum { SCREEN_WIDTH = 160, SCREEN_HEIGHT = 120 };
enum { KEY_LEFT = 1, KEY_RIGHT = 2, KEY_UP = 4, KEY_DOWN = 8, KEY_A = 16, KEY_B = 32, KEY_START = 64 };

// ---------------------------------------------------------------- numbers

unsigned random_state = 0x2545F491;

unsigned random_bits(void) {
  random_state ^= random_state << 13;
  random_state ^= random_state >> 17;
  random_state ^= random_state << 5;
  return random_state;
}

int random_below(int limit) {
  return __mulhu(random_bits(), limit);
}

int absolute(int value) {
  return value < 0 ? -value : value;
}

// One quarter of a sine wave, 1.0 = 16384.
const short quarter_sine[65] = {
  0, 402, 804, 1205, 1606, 2006, 2404, 2801, 3196, 3590, 3981, 4370, 4756, 5139, 5520, 5897, 6270,
  6639, 7005, 7366, 7723, 8076, 8423, 8765, 9102, 9434, 9760, 10080, 10394, 10702, 11003, 11297, 11585,
  11866, 12140, 12406, 12665, 12916, 13160, 13395, 13623, 13842, 14053, 14256, 14449, 14635, 14811, 14978,
  15137, 15286, 15426, 15557, 15679, 15791, 15893, 15986, 16069, 16143, 16207, 16261, 16305, 16340, 16364,
  16379, 16384
};

// Sine of an angle where 4096 is a full turn, blending between table entries.
int sine(int angle) {
  int within = angle & 1023;
  if (angle & 1024) within = 1024 - within;
  int entry = within >> 4;
  int value = quarter_sine[entry];
  if (within & 15) value += (quarter_sine[entry + 1] - value) * (within & 15) >> 4;
  return angle & 2048 ? -value : value;
}

int cosine(int angle) {
  return sine(angle + 1024);
}

// ---------------------------------------------------------------- colour

int palette_full[256];  // the palette at full brightness; PALETTE holds the dimmed copy on show
int brightness = 256;

// Blends two 0xRRGGBB colours, amount 0..256. Red and blue share one multiply.
int mix(int from, int to, int amount) {
  int keep = 256 - amount;
  unsigned red_blue = (unsigned)(from & 0xFF00FF) * keep + (unsigned)(to & 0xFF00FF) * amount;
  unsigned green = (from & 0x00FF00) * keep + (to & 0x00FF00) * amount;
  return (red_blue >> 8 & 0xFF00FF) | (green >> 8 & 0x00FF00);
}

void set_color(int index, int color) {
  palette_full[index] = color;
  PALETTE[index] = brightness == 256 ? color : mix(0, color, brightness);
}

// Fills count palette entries with a gradient.
void set_ramp(int first, int count, int from, int to) {
  int step = count > 1 ? 65536 / (count - 1) : 0;
  for (int i = 0; i < count; i++) set_color(first + i, mix(from, to, (i * step + 128) >> 8));
}

void set_brightness(int level) {
  brightness = level;
  for (int i = 0; i < 256; i++) PALETTE[i] = mix(0, palette_full[i], level);
}

// ---------------------------------------------------------------- drawing

void fill_rect(int x, int y, int width, int height, int color) {
  int four_pixels = color * 0x01010101;
  unsigned char *row = SCREEN + y * SCREEN_WIDTH + x;
  for (; height > 0; height--) {
    unsigned char *pixel = row;
    unsigned char *end = row + width;
    while (((int)pixel & 3) && pixel < end) *pixel++ = color;
    while (pixel + 16 <= end) {
      int *word = (int *)pixel;
      word[0] = four_pixels;
      word[1] = four_pixels;
      word[2] = four_pixels;
      word[3] = four_pixels;
      pixel += 16;
    }
    while (pixel < end) *pixel++ = color;
    row += SCREEN_WIDTH;
  }
}

void frame_rect(int x, int y, int width, int height, int top_left, int bottom_right) {
  fill_rect(x, y, width, 1, top_left);
  fill_rect(x, y, 1, height, top_left);
  fill_rect(x, y + height - 1, width, 1, bottom_right);
  fill_rect(x + width - 1, y, 1, height, bottom_right);
}

// ---------------------------------------------------------------- text
// Glyphs are stored as columns, lowest bit at the top, for the characters ' ' to '^'.
// Trailing empty columns are not drawn, so both fonts are proportional.

// The small font is 5 pixels tall: five bits per column, one glyph per word.
const int small_font[63] = {
  0x0, 0x17, 0x0, 0x0, 0x0, 0x0, 0x0, 0x3, 0x22E,
  0x1D1, 0x288A, 0x11C4, 0x110, 0x1084, 0x10, 0xC98, 0x7E3F, 0x43F2,
  0x5EBD, 0x7EB1, 0x7C87, 0x76B7, 0x76BF, 0x1F21, 0x7EBF, 0x7EB7, 0xA,
  0x0, 0x7DC4, 0x294A, 0x11DF, 0xAA1, 0x0, 0x78BE, 0x2ABF, 0x462E,
  0x3A3F, 0x46BF, 0x4BF, 0x762E, 0x7C9F, 0x1F, 0x3E08, 0x6C9F, 0x421F,
  0x1F1105F, 0xF905F, 0x3A2E, 0x8BF, 0xB262E, 0x68BF, 0x26B2, 0x7E1, 0x7E1F,
  0x3E0F, 0x1F4111F, 0x6C9B, 0xF83, 0x4EB9, 0x0, 0x0, 0x0, 0x431CC4
};

// The large font is 7 pixels tall: one byte per column, five columns.
const unsigned char large_font[59][5] = {
  {0x00, 0x00, 0x00}, {0x5F}, {0x07, 0x00, 0x07}, {0x14, 0x7F, 0x14, 0x7F, 0x14},
  {0x24, 0x2A, 0x7F, 0x2A, 0x12}, {0x23, 0x13, 0x08, 0x64, 0x62}, {0x36, 0x49, 0x56, 0x20, 0x50}, {0x07},
  {0x1C, 0x22, 0x41}, {0x41, 0x22, 0x1C}, {0x2A, 0x1C, 0x7F, 0x1C, 0x2A}, {0x08, 0x08, 0x3E, 0x08, 0x08},
  {0x80, 0x60}, {0x08, 0x08, 0x08, 0x08}, {0x60, 0x60}, {0x60, 0x18, 0x06, 0x01},
  {0x3E, 0x41, 0x41, 0x41, 0x3E}, {0x42, 0x7F, 0x40}, {0x62, 0x51, 0x49, 0x49, 0x46},
  {0x22, 0x41, 0x49, 0x49, 0x36}, {0x18, 0x14, 0x12, 0x7F, 0x10}, {0x27, 0x45, 0x45, 0x45, 0x39},
  {0x3E, 0x49, 0x49, 0x49, 0x32}, {0x01, 0x71, 0x09, 0x05, 0x03}, {0x36, 0x49, 0x49, 0x49, 0x36},
  {0x26, 0x49, 0x49, 0x49, 0x3E}, {0x36, 0x36}, {0x80, 0x76}, {0x08, 0x14, 0x22, 0x41},
  {0x14, 0x14, 0x14, 0x14}, {0x41, 0x22, 0x14, 0x08}, {0x02, 0x01, 0x59, 0x09, 0x06},
  {0x3E, 0x41, 0x5D, 0x59, 0x4E}, {0x7E, 0x09, 0x09, 0x09, 0x7E}, {0x7F, 0x49, 0x49, 0x49, 0x36},
  {0x3E, 0x41, 0x41, 0x41, 0x22}, {0x7F, 0x41, 0x41, 0x41, 0x3E}, {0x7F, 0x49, 0x49, 0x49, 0x41},
  {0x7F, 0x09, 0x09, 0x09, 0x01}, {0x3E, 0x41, 0x49, 0x49, 0x7A}, {0x7F, 0x08, 0x08, 0x08, 0x7F},
  {0x41, 0x7F, 0x41}, {0x20, 0x40, 0x40, 0x40, 0x3F}, {0x7F, 0x08, 0x14, 0x22, 0x41},
  {0x7F, 0x40, 0x40, 0x40, 0x40}, {0x7F, 0x02, 0x0C, 0x02, 0x7F}, {0x7F, 0x04, 0x08, 0x10, 0x7F},
  {0x3E, 0x41, 0x41, 0x41, 0x3E}, {0x7F, 0x09, 0x09, 0x09, 0x06}, {0x3E, 0x41, 0x51, 0x21, 0x5E},
  {0x7F, 0x09, 0x19, 0x29, 0x46}, {0x26, 0x49, 0x49, 0x49, 0x32}, {0x01, 0x01, 0x7F, 0x01, 0x01},
  {0x3F, 0x40, 0x40, 0x40, 0x3F}, {0x1F, 0x20, 0x40, 0x20, 0x1F}, {0x3F, 0x40, 0x38, 0x40, 0x3F},
  {0x63, 0x14, 0x08, 0x14, 0x63}, {0x07, 0x08, 0x70, 0x08, 0x07}, {0x61, 0x51, 0x49, 0x45, 0x43}
};

// Draws text in the small font and returns the x where the next character would go.
int draw_text(int x, int y, const char *text, int color) {
  for (; *text; text++) {
    unsigned glyph = small_font[*text - ' '];
    if (*text == ' ') x += 2;
    for (; glyph; glyph >>= 5) {
      unsigned char *pixel = SCREEN + y * SCREEN_WIDTH + x;
      for (int column = glyph & 31; column; column >>= 1) {
        if (column & 1) *pixel = color;
        pixel += SCREEN_WIDTH;
      }
      x++;
    }
    x++;
  }
  return x;
}

int text_width(const char *text) {
  int width = 0;
  for (; *text; text++) {
    width += *text == ' ' ? 3 : 1;
    for (unsigned glyph = small_font[*text - ' ']; glyph; glyph >>= 5) width++;
  }
  return width - 1;
}

void draw_centered(int center, int y, const char *text, int color) {
  draw_text(center - (text_width(text) >> 1), y, text, color);
}

// Draws one large character with square pixels of the given size; each row takes the next colour,
// so a palette ramp turns into a vertical gradient. Returns the width used.
int draw_large(int x, int y, int character, int size, int color, int color_step) {
  const unsigned char *columns = large_font[character - ' '];
  int width = 5;
  if (character == ' ') return size * 3;
  while (columns[width - 1] == 0) width--;
  for (int column = 0; column < width; column++) {
    for (int row = 0; row < 8; row++) {
      if (columns[column] >> row & 1)
        fill_rect(x + column * size, y + row * size, size, size, color + row * color_step);
    }
  }
  return (width + 1) * size;
}

int draw_large_text(int x, int y, const char *text, int size, int color, int color_step) {
  for (; *text; text++) x += draw_large(x, y, *text, size, color, color_step);
  return x;
}

char number_text[12];

// Writes a number as decimal digits. Dividing by ten is a multiply by 0.1 in fixed point.
char *format_number(unsigned value) {
  char *digit = number_text + 11;
  *digit = 0;
  do {
    unsigned tenth = __mulhu(value, 0xCCCCCCCD) >> 3;
    *--digit = '0' + (value - tenth * 10);
    value = tenth;
  } while (value);
  return digit;
}

// ---------------------------------------------------------------- sound
// One square wave. Effects are {hertz, ticks} pairs, tunes are {semitone, ticks} pairs.

const unsigned short note_hertz[37] = {
  0, 131, 139, 147, 156, 165, 175, 185, 196, 208, 220, 233, 247, 262, 277, 294, 311, 330, 349, 370, 392,
  415, 440, 466, 494, 523, 554, 587, 622, 659, 698, 740, 784, 831, 880, 932, 988
};

const unsigned short *effect;     // what is left of the current effect, or 0
int effect_ticks;
const unsigned char *tune_start;  // the looping tune, or 0
const unsigned char *tune;
int tune_ticks;
int muted;

void play(const unsigned short *new_effect) {
  if (muted) return;
  effect = new_effect;
  effect_ticks = effect[1];
}

void play_tune(const unsigned char *new_tune) {
  tune_start = tune = new_tune;
  tune_ticks = new_tune ? new_tune[1] : 0;
}

void silence(void) {
  effect = 0;
  play_tune(0);
  TONE = 0;
}

void update_sound(int ticks) {
  int hertz = 0;
  if (tune) {
    tune_ticks -= ticks;
    while (tune_ticks <= 0) {
      tune += 2;
      if (tune[1] == 0) tune = tune_start;
      tune_ticks += tune[1];
    }
    if (tune_ticks > 2) hertz = note_hertz[tune[0]];  // a short gap separates the notes
  }
  if (effect) {
    effect_ticks -= ticks;
    if (effect_ticks <= 0) {
      effect += 2;
      effect_ticks = effect[1];
      if (effect_ticks == 0) effect = 0;
    }
    if (effect) hertz = effect[0];
  }
  TONE = hertz;
}

const unsigned short sound_move[] = {440, 1, 0, 0};
const unsigned short sound_select[] = {523, 3, 784, 3, 1047, 5, 0, 0};
const unsigned short sound_back[] = {523, 3, 392, 3, 262, 5, 0, 0};

// ---------------------------------------------------------------- time and keys

int frame_now;
int keys_held;
int keys_pressed;   // went down since the last frame
int keys_repeated;  // pressed, or held long enough to repeat
int repeat_ticks;
int start_ticks;
int idle_ticks;     // since anything was held
int quit;           // set by B+start, or by holding start: back to the menu

void read_keys(int ticks) {
  int now = KEYS;
  keys_pressed = now & ~keys_held;
  keys_held = now;
  keys_repeated = keys_pressed;
  repeat_ticks -= ticks;
  if (keys_pressed) {
    repeat_ticks = 16;
    random_state += CYCLE;  // the player's timing is the only true randomness here
  } else if (repeat_ticks <= 0) {
    keys_repeated = keys_held;
    repeat_ticks = 5;
  }
  idle_ticks = now ? 0 : idle_ticks + ticks;
  start_ticks = now & KEY_START ? start_ticks + ticks : 0;
  if (start_ticks >= 60 || (now & (KEY_B | KEY_START)) == (KEY_B | KEY_START)) quit = 1;
}

// Waits for the next 60 Hz tick and returns how many have passed since the last call.
int next_frame(void) {
  int tick = FRAME;
  while (tick == frame_now) tick = FRAME;
  int ticks = tick - frame_now;
  frame_now = tick;
  read_keys(ticks);
  update_sound(ticks);
  return ticks;
}

void fade_out(void) {
  for (int level = 224; level >= 0; level -= 32) {
    next_frame();
    set_brightness(level);
  }
  TONE = 0;
}

void fade_in(void) {
  for (int level = 32; level <= 256; level += 32) {
    next_frame();
    set_brightness(level);
  }
}
