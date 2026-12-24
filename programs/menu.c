// menu.c: the title screen. After it is drawn, everything that moves here moves by palette alone.

enum { MENU_ITEMS = 4, MENU_ITEM_COLORS = 116, MENU_TITLE = 16, MENU_LETTERS = 14, MENU_X = 22, MENU_Y = 65 };

const char menu_names[MENU_ITEMS][8] = {"STACK", "DEEP", "DIVE", "WORM"};
const char menu_lines[MENU_ITEMS][24] = {
  "FIT THE FALLING PIECES", "FIND THE STAIRS DOWN", "FALL INTO A FRACTAL", "EAT, GROW, DIG DEEPER"
};
const int menu_colors[MENU_ITEMS] = {0x2FC4D6, 0xF07A35, 0xA45EE5, 0x5CC654};

int menu_choice;

// Each letter of the title owns seven colours, one per row, so light can sweep across it.
void draw_title(void) {
  const char *top = "ALL THE WAY";
  const char *bottom = "DOWN";
  int letter = 0;
  int x = 23;
  for (; *top; top++) {
    if (*top != ' ') {
      draw_large(x + 1, 8, *top, 2, 0, 0);
      draw_large(x + 1, 9, *top, 2, 0, 0);
    }
    x += draw_large(x, 7, *top, 2, MENU_TITLE + letter * 7, 1);
    if (*top != ' ') letter++;
  }
  x = 44;
  for (int y = 24; *bottom; bottom++) {
    draw_large(x + 2, y + 2, *bottom, 3, 0, 0);
    x += draw_large(x, y, *bottom, 3, MENU_TITLE + letter * 7, 1);
    letter++;
    y += 4;  // every letter a step further down
  }
}

void shimmer_title(void) {
  int time = frame_now * 3;
  for (int letter = 0; letter < MENU_LETTERS - 1; letter++) {
    int glow = (letter * 22 - time) & 511;
    for (int row = 0; row < 7; row++) {
      int color = mix(0xFFE9A8, 0xF0506E, row * 42);
      int light = absolute(glow + row * 8 - 256);
      PALETTE[MENU_TITLE + letter * 7 + row] = light < 64 ? mix(0xFFFFFF, color, light * 4) : color;
    }
  }
}

void light_menu_item(int item, int lit) {
  int first = MENU_ITEM_COLORS + item * 3;
  int color = menu_colors[item];
  int pulse = 100 + (sine(frame_now * 48) >> 9);
  PALETTE[first] = lit ? mix(shared_colors[PANEL], color, pulse) : shared_colors[PANEL];
  PALETTE[first + 1] = lit ? 0xFFFFFF : color;
  PALETTE[first + 2] = lit ? mix(color, 0xFFFFFF, 170) : 0x6A7196;
}

void draw_menu(void) {
  set_brightness(0);
  set_shared_colors();
  set_shaft_colors(0x2E3C86, 0x8AA6FF, 0x04040C);
  draw_shaft();
  draw_title();
  frame_rect(MENU_X - 1, MENU_Y - 1, 118, 50, EDGE, EDGE_DARK);
  for (int item = 0; item < MENU_ITEMS; item++) {
    int first = MENU_ITEM_COLORS + item * 3, y = MENU_Y + item * 12;
    set_color(first, shared_colors[PANEL]);
    set_color(first + 1, menu_colors[item]);
    set_color(first + 2, 0x6A7196);
    fill_rect(MENU_X, y, 116, 12, first);
    draw_text(MENU_X + 5, y + 4, menu_names[item], first + 1);
    draw_text(MENU_X + 31, y + 4, menu_lines[item], first + 2);
  }
  for (int i = 0; i < 98; i++) set_color(MENU_TITLE + i, mix(0xFFE9A8, 0xF0506E, i % 7 * 42));
}

// Shows the menu and returns the chosen program, or -1 if nobody seems to be there.
int run_menu(void) {
  draw_menu();
  fade_in();
  idle_ticks = 0;
  for (;;) {
    next_frame();
    fall_down_shaft();
    shimmer_title();
    if (keys_repeated & KEY_DOWN) menu_choice++;
    if (keys_repeated & KEY_UP) menu_choice--;
    menu_choice &= MENU_ITEMS - 1;
    for (int item = 0; item < MENU_ITEMS; item++) light_menu_item(item, item == menu_choice);
    if (keys_pressed & (KEY_A | KEY_START)) return menu_choice;
    if (idle_ticks > 360) return -1;
  }
}

void main(void) {
  for (;;) {
    int choice = run_menu();
    fade_out();
    if (choice <= 0) run_stack(choice < 0);
    else if (choice == 1) run_deep();
    else if (choice == 2) run_dive();
    else run_worm();
    fade_out();
    while (keys_held) next_frame();  // wait until the keys that brought us here are released
    quit = 0;
  }
}
