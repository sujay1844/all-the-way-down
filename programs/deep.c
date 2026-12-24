// deep.c: DEEP. A dungeon seen through 80 rays. Each ray walks the map square by square until it
// meets a wall, and the distance decides how tall a slice of texture to draw. No step along the
// way divides: one reciprocal table and a few multiplies do all the perspective.

enum { MAP_SIZE = 24, RAYS = 80, VIEW_HEIGHT = 96, HORIZON = 48, SHADES = 16, TONES = 14 };
enum { ROOMS = 6, GEMS = 3, MAX_DOORS = 10, THEMES = 5, TEXTURE_SIZE = 256 };

// What a map square holds. Everything from WALL up stops you.
enum { OPEN_FLOOR = 0, DOOR_ACROSS_X = 1, DOOR_ACROSS_Y = 2, WALL = 3, WALL_LAMP = 4, STAIRS = 5 };

// Textures, 16x16 texels each, in the shared workspace.
enum { TEXTURE_WALL, TEXTURE_LAMP, TEXTURE_DOOR, TEXTURE_STAIRS, TEXTURE_FLOOR, TEXTURE_CEILING };

// Palette: the shared colours, then 16 shades of 14 tones for the world, then map and gems.
enum {
  WORLD = 16, DEEP_MAP_WALL = 240, DEEP_MAP_FLOOR = 241, DEEP_MAP_DOOR = 242, DEEP_MAP_STAIRS = 243,
  DEEP_GEM = 244  // four facets
};

const char theme_names[THEMES][10] = {"CELLAR", "ROOTS", "FOUNDRY", "COPPER", "SILICON"};
// For each theme: main tones from dark to light, accent tones from dark to light, the darkness.
const int theme_colors[THEMES][5] = {
  {0x2A1E2C, 0xD8B48C, 0x8A3010, 0xFFD060, 0x0A0612},
  {0x1C2416, 0xA8A070, 0x1E6030, 0xB8F070, 0x040A08},
  {0x1E222C, 0xB4BCC8, 0x902010, 0xFFA040, 0x080606},
  {0x06281E, 0x4C9C78, 0x7A3C18, 0xFFC890, 0x020A0A},
  {0x181640, 0x8C90E0, 0x1C5C90, 0x90FFF0, 0x04020E}
};


// The big arrays share the workspace. The first 3072 bytes are textures.
#define MAP        ((unsigned char (*)[MAP_SIZE])(workspace + 3072))
#define STAIRS_WAY ((unsigned char (*)[MAP_SIZE])(workspace + 3648))  // steps from each square to the stairs
#define DOOR_GAP   ((unsigned char (*)[MAP_SIZE])(workspace + 4224))  // how far a door has slid open, 0..16; or SEEN
#define RECIPROCALS  ((unsigned short *)(workspace + 4800))           // 128 entries
#define ROW_SHADE    ((unsigned short *)(workspace + 5056))           // how dark each row below the horizon is
#define ROW_DISTANCE ((int *)(workspace + 5152))                      // and how far away its floor is
#define RAY_DISTANCE ((unsigned short *)(workspace + 5344))           // distance to the wall in each column

enum { SEEN = 128 };  // added to DOOR_GAP once the minimap may show a square

struct room { int x, y, width, height; };
struct room rooms[ROOMS];

struct gem {
  int x, y, taken;
  int ahead;               // distance in front of you, 1.0 = 16384
  int first, last;         // the columns it covers this frame, if any
  int top, bottom, texel_step;
};
struct gem gems[GEMS];

// Positions are fixed point with 65536 to a square; angles have 4096 to a turn.
int eye_x, eye_y, eye_angle;
int look_x, look_y;  // cosine and sine of the angle, 1.0 = 16384
int depth_level, gems_found, autopilot, stairs_x, stairs_y;


unsigned short *texture(int which) {
  return (unsigned short *)workspace + which * TEXTURE_SIZE;
}

// 2^34 / value, by table and one step of Newton's method. value is at least 8.
unsigned reciprocal(unsigned value) {
  int shift = 0;
  if (value < 1 << 16) { value <<= 16; shift = 16; }
  if (value < 1 << 24) { value <<= 8; shift += 8; }
  if (value < 1 << 28) { value <<= 4; shift += 4; }
  if (value < 1 << 30) { value <<= 2; shift += 2; }
  if (value < 0x80000000) { value <<= 1; shift += 1; }
  unsigned guess = (unsigned)RECIPROCALS[value >> 24 & 127] << 15;
  unsigned error = 0x80000000 - __mulhu(value, guess);
  return __mulhu(guess, error) << 2 >> (28 - shift);
}

void prepare_tables(void) {
  for (int i = 0; i < 128; i++) RECIPROCALS[i] = 16777216 / (257 + i * 2);
  for (int row = 0; row < HORIZON; row++) {
    int distance = (64 << 14) / (row + 1);
    int shade = distance >> 13;
    ROW_DISTANCE[row] = distance;
    ROW_SHADE[row] = (shade > SHADES - 1 ? SHADES - 1 : shade) * TONES * 257;
  }
}

// ---------------------------------------------------------------- textures
// A texel is a tone: 0..7 along the theme's main colours, 8..13 along its accent.

int wall_tone(int theme, int u, int v, int noise) {
  if (theme == 0) {  // bricks
    int along = (u + (v & 4)) & 7;
    if ((v & 3) == 3 || along == 7) return 1;
    return ((v & 3) == 0 || along == 0 ? 5 : 4) + (noise > 200) - (noise < 60);
  }
  if (theme == 1) {  // earth and roots
    int root = absolute(u - 4 - (sine(v * 256) >> 13));
    int thin_root = absolute(u - 12 - (sine(v * 256 + 1500) >> 13));
    if (root < 2) return 9 + root + (noise > 160);
    if (thin_root == 0) return 9;
    return 2 + (noise >> 6);
  }
  if (theme == 2) {  // riveted plates
    int edge_u = u & 15, edge_v = v & 7;
    if (edge_u == 0 || edge_v == 0) return 6;
    if (edge_u == 15 || edge_v == 7) return 1;
    if ((edge_u == 2 || edge_u == 13) && edge_v == 2) return 7;
    return 3 + (noise > 170) + (edge_v < 3);
  }
  if (theme == 3) {  // copper tracks on a green board
    if ((u & 7) == 2 && (v & 7) == 2) return 13;
    if ((u & 7) == 2 && v < 12) return 11;
    if ((v & 7) == 2 && u > 6) return 10;
    if (((u + v) & 15) == 5) return 10;
    return 3 + (noise > 220);
  }
  // silicon: rows of cells
  if ((v & 7) == 0) return 12;
  if ((v & 7) == 7) return 1;
  if ((u & 3) == 0) return 2;
  return ((u >> 2) + (v >> 3)) & 1 ? 5 + (noise > 190) : 4 - (noise > 190);
}

int tone_at(int which, int theme, int u, int v, int noise) {
  int ring_u = absolute(u * 2 - 15) >> 1, ring_v = absolute(v * 2 - 15) >> 1;
  int ring = ring_u > ring_v ? ring_u : ring_v;
  switch (which) {
    case TEXTURE_WALL:
      return wall_tone(theme, u, v, noise);
    case TEXTURE_LAMP:
      if (ring_u < 2 && ring_v < 4) return ring_u == 0 && ring_v < 3 ? 13 : 11;
      if (ring_u < 3 && ring_v < 5) return 0;
      return wall_tone(theme, u, v, noise);
    case TEXTURE_DOOR:
      if (ring == 7) return 1;
      if (ring == 6) return 9;
      if (ring_v == 0) return 11;
      return (u & 3) == 3 ? 2 : 5 + (noise > 180) - (v > 10);
    case TEXTURE_STAIRS:  // a bright doorway with steps leading down out of sight
      if (ring_u == 7 || v == 0) return 7;
      if (ring_u == 6 || v == 1) return 2;
      return v & 1 ? 8 + ((15 - v) >> 2) : 13 - ((15 - v) >> 2);
    case TEXTURE_FLOOR:
      if (theme >= 3) return (u & 7) == 0 || (v & 7) == 0 ? 1 : 2 + (noise > 200);
      return u == 0 || v == 0 ? 1 : 3 + (noise > 150) - (noise < 40);
    default:
      return (u & 7) == 0 || (v & 15) == 0 ? 0 : 1 + (noise > 150);
  }
}

void make_textures(int theme) {
  for (int which = TEXTURE_WALL; which <= TEXTURE_CEILING; which++) {
    unsigned short *texel = texture(which);
    for (int u = 0; u < 16; u++) {
      // Two pixels are drawn at a time, so each texel holds its tone twice.
      for (int v = 0; v < 16; v++) *texel++ = (WORLD + tone_at(which, theme, u, v, random_bits() >> 24)) * 257;
    }
  }
}

void set_deep_palette(int theme) {
  const int *colors = theme_colors[theme];
  for (int shade = 0; shade < SHADES; shade++) {
    int darkness = shade * 16;
    for (int tone = 0; tone < 8; tone++)
      set_color(WORLD + shade * TONES + tone, mix(mix(colors[0], colors[1], tone * 36), colors[4], darkness));
    for (int tone = 0; tone < 6; tone++)  // accents glow: they fade half as fast
      set_color(WORLD + shade * TONES + 8 + tone, mix(mix(colors[2], colors[3], tone * 51), colors[4], darkness >> 1));
  }
  set_shared_colors();
  set_color(DEEP_MAP_WALL, mix(colors[1], 0x0B0D1A, 90));
  set_color(DEEP_MAP_FLOOR, mix(colors[0], 0x4A5388, 90));
  set_color(DEEP_MAP_DOOR, mix(colors[2], colors[3], 100));
  set_color(DEEP_MAP_STAIRS, colors[3]);
  set_ramp(DEEP_GEM, 4, 0x7A2A90, 0xFFC8F8);
}

// ---------------------------------------------------------------- digging a floor

void dig(int x, int y) {
  MAP[y][x] = OPEN_FLOOR;
}

// Counts steps outwards from one square, leaving each square's distance in stairs_way.
// Returns the last square reached, which is the farthest away.
int flood_from(int start_x, int start_y) {
  unsigned short *queue = (unsigned short *)workspace;
  int head = 0, tail = 1;
  for (int y = 0; y < MAP_SIZE; y++) {
    for (int x = 0; x < MAP_SIZE; x++) STAIRS_WAY[y][x] = 255;
  }
  STAIRS_WAY[start_y][start_x] = 0;
  queue[0] = start_y * MAP_SIZE + start_x;
  while (head < tail) {
    int square = queue[head++];
    int steps = STAIRS_WAY[0][square] + 1;
    for (int side = 0; side < 4; side++) {
      int next = square + (side == 0 ? 1 : side == 1 ? -1 : side == 2 ? MAP_SIZE : -MAP_SIZE);
      if (MAP[0][next] >= WALL || STAIRS_WAY[0][next] <= steps) continue;
      STAIRS_WAY[0][next] = steps;
      queue[tail++] = next;
    }
  }
  return queue[tail - 1];
}

void dig_rooms(void) {
  for (int i = 0; i < ROOMS; i++) {
    struct room *room = &rooms[i];
    // Spread the rooms over a 3 by 2 grid, each somewhere in its own part.
    room->width = 3 + random_below(3);
    room->height = 3 + random_below(5);
    room->x = 1 + i % 3 * 8 + random_below(7 - room->width);
    room->y = 1 + (i >= 3 ? 12 : 0) + random_below(10 - room->height);
    for (int y = 0; y < room->height; y++) {
      for (int x = 0; x < room->width; x++) dig(room->x + x, room->y + y);
    }
  }
  // Join them in a loop with corridors that turn once.
  for (int i = 0; i < ROOMS; i++) {
    const unsigned char tour[7] = {0, 1, 2, 5, 4, 3, 0};
    struct room *from = &rooms[tour[i]];
    struct room *to = &rooms[tour[i + 1]];
    int x = from->x + (from->width >> 1), y = from->y + (from->height >> 1);
    int goal_x = to->x + (to->width >> 1), goal_y = to->y + (to->height >> 1);
    if (i == 5 && random_bits() & 1) break;
    while (x != goal_x) {
      x += x < goal_x ? 1 : -1;
      dig(x, y);
    }
    while (y != goal_y) {
      y += y < goal_y ? 1 : -1;
      dig(x, y);
    }
  }
}

// Doors go where a corridor square has walls on two sides and a wider space beyond.
void hang_doors(void) {
  int doors = 0;
  for (int y = 2; y < MAP_SIZE - 2; y++) {
    for (int x = 2; x < MAP_SIZE - 2; x++) {
      unsigned char *square = &MAP[y][x];
      if (*square != OPEN_FLOOR || doors == MAX_DOORS) continue;
      int west = square[-1], east = square[1], north = square[-MAP_SIZE], south = square[MAP_SIZE];
      int beside_room;
      if (north == WALL && south == WALL && west == OPEN_FLOOR && east == OPEN_FLOOR) {
        beside_room = square[1 - MAP_SIZE] + square[1 + MAP_SIZE] < WALL * 2 ||
                      square[-1 - MAP_SIZE] + square[-1 + MAP_SIZE] < WALL * 2;
        if (beside_room) { *square = DOOR_ACROSS_X; doors++; }
      } else if (west == WALL && east == WALL && north == OPEN_FLOOR && south == OPEN_FLOOR) {
        beside_room = square[MAP_SIZE - 1] + square[MAP_SIZE + 1] < WALL * 2 ||
                      square[-MAP_SIZE - 1] + square[-MAP_SIZE + 1] < WALL * 2;
        if (beside_room) { *square = DOOR_ACROSS_Y; doors++; }
      }
    }
  }
}

void make_floor(void) {
  for (int y = 0; y < MAP_SIZE; y++) {
    for (int x = 0; x < MAP_SIZE; x++) {
      MAP[y][x] = (x * 5 + y * 3) % 7 == 0 ? WALL_LAMP : WALL;
      DOOR_GAP[y][x] = 0;
    }
  }
  dig_rooms();
  struct room *start = &rooms[random_below(ROOMS)];
  int start_x = start->x + 1, start_y = start->y + 1;

  // The stairs go into the wall beside the farthest square.
  int farthest = flood_from(start_x, start_y);
  int stairs = farthest + (MAP[0][farthest - MAP_SIZE] >= WALL ? -MAP_SIZE : MAP[0][farthest + MAP_SIZE] >= WALL ? MAP_SIZE
                           : MAP[0][farthest - 1] >= WALL ? -1 : 1);
  MAP[0][stairs] = STAIRS;
  stairs_y = stairs / MAP_SIZE;
  stairs_x = stairs - stairs_y * MAP_SIZE;
  hang_doors();
  flood_from(farthest % MAP_SIZE, farthest / MAP_SIZE);

  for (int i = 0; i < GEMS; i++) {
    struct room *room = &rooms[random_below(2) + i * 2];
    gems[i].x = (room->x + random_below(room->width)) * 65536 + 32768;
    gems[i].y = (room->y + random_below(room->height)) * 65536 + 32768;
    gems[i].taken = 0;
  }
  // The first gem is in plain sight, in the far corner of the room you start in.
  gems[0].x = (start->x + start->width) * 65536 - 32768;
  gems[0].y = (start->y + start->height) * 65536 - 32768;
  eye_x = start_x * 65536 + 32768;
  eye_y = start_y * 65536 + 32768;
  eye_angle = 512;
}

// ---------------------------------------------------------------- the view

// The floor and ceiling mirror each other, so one position lights a patch of each.
void draw_floor(int column, int row, int ray_x, int ray_y) {
  const unsigned short *floor_texels = texture(TEXTURE_FLOOR);
  const unsigned short *ceiling_texels = texture(TEXTURE_CEILING);
  row &= ~1;  // patches are two rows tall and line up; the wall is painted over the first
  unsigned char *below = SCREEN + (HORIZON + row) * SCREEN_WIDTH + column * 2;
  unsigned char *above = SCREEN + (HORIZON - 1 - row) * SCREEN_WIDTH + column * 2;
  int from_x = eye_x << 12, from_y = eye_y << 12;
  for (; row < HORIZON; row += 2) {
    int distance = ROW_DISTANCE[row];
    int shade = ROW_SHADE[row];
    int floor_x = from_x + distance * ray_x;  // 2^28 to a square; whole squares overflow away
    int floor_y = from_y + distance * ray_y;
    int spot = (floor_x >> 20 & 0xF0) | (floor_y >> 24 & 15);
    int color = floor_texels[spot] + shade;
    ((unsigned short *)below)[0] = color;
    ((unsigned short *)below)[SCREEN_WIDTH / 2] = color;
    int ceiling_color = ceiling_texels[spot] + shade;
    ((unsigned short *)above)[0] = ceiling_color;
    ((unsigned short *)above)[-SCREEN_WIDTH / 2] = ceiling_color;
    below += SCREEN_WIDTH * 2;
    above -= SCREEN_WIDTH * 2;
  }
}

void cast_ray(int column, int ray_x, int ray_y) {
  int step_x = ray_x < 0 ? -1 : 1, step_y = ray_y < 0 ? -MAP_SIZE : MAP_SIZE;
  int size_x = absolute(ray_x) | 8, size_y = absolute(ray_y) | 8;
  // Distance to the next grid line in x and in y, 4096 to a square.
  int next_x = eye_x >> 4 & 4095, next_y = eye_y >> 4 & 4095;
  if (ray_x > 0) next_x = 4096 - next_x;
  if (ray_y > 0) next_y = 4096 - next_y;
  // The ray meets the x line first if next_x / size_x < next_y / size_y; cross-multiplied, no division.
  int race_x = next_x * size_y, race_y = next_y * size_x;
  int stride_x = size_y << 12, stride_y = size_x << 12;
  unsigned char *square = &MAP[eye_y >> 16][eye_x >> 16];
  int hit, across_x, reached = 0, along, slid = 0;

  for (;;) {
    across_x = race_x < race_y;
    if (across_x) {
      square += step_x;
      reached = next_x;
      race_x += stride_x;
      next_x += 4096;
    } else {
      square += step_y;
      reached = next_y;
      race_y += stride_y;
      next_y += 4096;
    }
    hit = *square;
    if (hit == OPEN_FLOOR) continue;
    if (hit >= WALL) break;
    // A door stands in the middle of its square, half a step further on.
    if (across_x) {
      if (hit != DOOR_ACROSS_X || race_x - (stride_x >> 1) > race_y) continue;
    } else {
      if (hit != DOOR_ACROSS_Y || race_y - (stride_y >> 1) > race_x) continue;
    }
    reached += 2048;
    int door_distance = __mulhu(reached << 14, reciprocal(across_x ? size_x : size_y));
    int door_along = (across_x ? eye_y : eye_x) + __mulh(door_distance << 10, (across_x ? ray_y : ray_x) << 10);
    slid = DOOR_GAP[0][square - MAP[0]] & 31;
    if ((door_along >> 12 & 15) >= slid) break;
    slid = 0;
  }

  // Distance, 1.0 = 16384, measured straight ahead so that flat walls look flat.
  int distance = __mulhu(reached << 14, reciprocal(across_x ? size_x : size_y));
  if (distance < 1024) distance = 1024;
  RAY_DISTANCE[column] = distance >> 4;
  if (across_x) along = eye_y + __mulh(distance << 10, ray_y << 10);
  else along = eye_x + __mulh(distance << 10, ray_x << 10);
  int texture_column = (along >> 12 & 15) - slid;

  int which = hit < WALL ? TEXTURE_DOOR : hit - WALL;
  if (hit == STAIRS) which = TEXTURE_STAIRS;
  const unsigned short *texels = texture(which) + texture_column * 16;
  int shade = (distance >> 13) + (across_x ? 0 : 2);
  if (hit == STAIRS) shade >>= 2;
  if (shade > SHADES - 1) shade = SHADES - 1;
  shade *= TONES * 257;

  // Walk down the 16 texels, painting each as a run of equal pixels. Positions have 65536 to a row.
  int rows_per_texel = reciprocal(distance) >> 1;
  int edge = (HORIZON << 16) - rows_per_texel * 8;
  int bottom = (edge >> 16) + (rows_per_texel >> 12);
  if (bottom < VIEW_HEIGHT) draw_floor(column, bottom - HORIZON, ray_x, ray_y);
  unsigned char *column_top = SCREEN + column * 2;
  unsigned char *pixel = column_top;
  if (edge > 0) pixel += (edge >> 16) * SCREEN_WIDTH;
  for (int texel = 0; texel < 16; texel++) {
    edge += rows_per_texel;
    int next_row = edge >> 16;
    if (next_row <= 0) continue;
    if (next_row > VIEW_HEIGHT) next_row = VIEW_HEIGHT;
    unsigned char *run_end = column_top + next_row * SCREEN_WIDTH;
    int color = texels[texel] + shade;
    while (pixel < run_end) {
      *(unsigned short *)pixel = color;
      pixel += SCREEN_WIDTH;
    }
    if (next_row == VIEW_HEIGHT) return;
  }
}

const unsigned char gem_shape[8][8] = {
  {0, 0, 0, 4, 3, 0, 0, 0}, {0, 0, 4, 4, 3, 2, 0, 0}, {0, 4, 4, 3, 3, 2, 2, 0}, {4, 4, 3, 3, 3, 2, 2, 1},
  {3, 3, 3, 2, 2, 2, 1, 1}, {0, 3, 2, 2, 2, 1, 1, 0}, {0, 0, 2, 2, 1, 1, 0, 0}, {0, 0, 0, 2, 1, 0, 0, 0}
};

// Works out where a gem appears this frame.
void place_gem(struct gem *gem) {
  gem->last = 0;
  if (gem->taken) return;
  int away_x = (gem->x - eye_x) >> 4, away_y = (gem->y - eye_y) >> 4;
  int ahead = (away_x * (look_x >> 2) + away_y * (look_y >> 2)) >> 10;
  int aside = (away_y * (look_x >> 2) - away_x * (look_y >> 2)) >> 10;
  if (ahead < 4096) return;
  int scale = reciprocal(ahead) >> 13;  // pixels per square at that distance
  int size = scale * 5 >> 4;
  if (size < 2) return;
  gem->ahead = ahead;
  gem->first = (80 + (aside * scale >> 14) - (size >> 1)) >> 1;
  gem->last = gem->first + (size >> 1);
  gem->top = HORIZON + (scale >> 3) + (sine(frame_now * 64) * scale >> 18) - (size >> 1);
  gem->bottom = gem->top + size;
  gem->texel_step = (8 << 16) / size;
}

// Paints one column of a gem, straight after the wall behind it so that it never flickers.
void draw_gem_slice(struct gem *gem, int column) {
  if (RAY_DISTANCE[column] < gem->ahead >> 4) return;
  int u = (column - gem->first) * 2 * gem->texel_step >> 16 & 7;
  int texel = 0;
  unsigned char *pixel = SCREEN + gem->top * SCREEN_WIDTH + column * 2;
  for (int row = gem->top; row < gem->bottom && row < VIEW_HEIGHT; row++) {
    int facet = gem_shape[texel >> 16 & 7][u];
    if (facet && row >= 0) pixel[0] = pixel[1] = DEEP_GEM - 1 + facet;
    texel += gem->texel_step;
    pixel += SCREEN_WIDTH;
  }
}

void draw_view(void) {
  look_x = cosine(eye_angle);
  look_y = sine(eye_angle);
  // Rays fan out across a plane one square ahead; neighbours differ by a constant.
  int fan_x = -look_y, fan_y = look_x;
  int ray_x = look_x * 64 - fan_x * 40 + (fan_x >> 1), ray_y = look_y * 64 - fan_y * 40 + (fan_y >> 1);
  for (int i = 0; i < GEMS; i++) place_gem(&gems[i]);
  for (int column = 0; column < RAYS; column++) {
    cast_ray(column, ray_x >> 6, ray_y >> 6);
    for (int i = 0; i < GEMS; i++) if (column >= gems[i].first && column < gems[i].last) draw_gem_slice(&gems[i], column);
    ray_x += fan_x;
    ray_y += fan_y;
  }
}

// ---------------------------------------------------------------- instruments

void draw_map_square(int x, int y) {
  int square = MAP[y][x];
  int color = !(DOOR_GAP[y][x] & SEEN) ? PANEL : square == STAIRS ? DEEP_MAP_STAIRS : square >= WALL ? DEEP_MAP_WALL
              : square == OPEN_FLOOR ? DEEP_MAP_FLOOR : DEEP_MAP_DOOR;
  SCREEN[(VIEW_HEIGHT + y) * SCREEN_WIDTH + 134 + x] = color;
}

void reveal_around(int x, int y) {
  for (int near_y = y - 2; near_y <= y + 2; near_y++) {
    for (int near_x = x - 2; near_x <= x + 2; near_x++) {
      if (near_x < 0 || near_y < 0 || near_x >= MAP_SIZE || near_y >= MAP_SIZE) continue;
      DOOR_GAP[near_y][near_x] |= SEEN;
      draw_map_square(near_x, near_y);
    }
  }
}

void draw_you(void) {
  int x = eye_x >> 16, y = eye_y >> 16;
  reveal_around(x, y);
  SCREEN[(VIEW_HEIGHT + y) * SCREEN_WIDTH + 134 + x] = frame_now & 16 ? TEXT : DEEP_MAP_STAIRS;
}

void draw_gem_count(void) {
  for (int i = 0; i < GEMS; i++) {
    int color = i < gems_found ? DEEP_GEM + 2 : EDGE;
    for (int row = 0; row < 7; row++) {
      int half = row < 4 ? row : 6 - row;
      fill_rect(76 + i * 12 - half, 107 + row, half * 2 + 1, 1, color);
    }
  }
}

void draw_instruments(void) {
  fill_rect(0, VIEW_HEIGHT, SCREEN_WIDTH, 24, PANEL);
  fill_rect(0, VIEW_HEIGHT, 132, 1, EDGE);
  fill_rect(132, VIEW_HEIGHT, 1, 24, EDGE);
  int x = draw_text(6, 100, "DEPTH ", LABEL);
  draw_text(x, 100, format_number(depth_level + 1), TEXT);
  draw_large_text(6, 108, theme_names[depth_level % THEMES], 1, DEEP_MAP_STAIRS, 0);
  draw_text(73, 100, "GEMS", LABEL);
  draw_gem_count();
  for (int y = 0; y < MAP_SIZE; y++) {
    for (x = 0; x < MAP_SIZE; x++) draw_map_square(x, y);
  }
}

void draw_pilot(void) {
  fill_rect(110, 98, 21, 16, PANEL);
  if (autopilot) draw_text(112, 100, "AUTO", frame_now & 32 ? LABEL : TEXT);
}

// ---------------------------------------------------------------- walking

int blocked(int x, int y) {
  int square = MAP[y >> 16][x >> 16];
  if (square == OPEN_FLOOR) return 0;
  return square >= WALL || (DOOR_GAP[y >> 16][x >> 16] & 31) < 14;
}

// Moves one axis at a time, so that you slide along walls instead of sticking to them.
void walk(int move_x, int move_y) {
  int reach_x = move_x < 0 ? -16000 : 16000, reach_y = move_y < 0 ? -16000 : 16000;
  if (!blocked(eye_x + move_x + reach_x, eye_y - 12000) && !blocked(eye_x + move_x + reach_x, eye_y + 12000)) eye_x += move_x;
  if (!blocked(eye_x - 12000, eye_y + move_y + reach_y) && !blocked(eye_x + 12000, eye_y + move_y + reach_y)) eye_y += move_y;
}

void slide_doors(int ticks) {
  int your_x = eye_x >> 16, your_y = eye_y >> 16;
  for (int y = your_y - 4; y <= your_y + 4; y++) {
    for (int x = your_x - 4; x <= your_x + 4; x++) {
      if (x < 0 || y < 0 || x >= MAP_SIZE || y >= MAP_SIZE) continue;
      if (MAP[y][x] == OPEN_FLOOR || MAP[y][x] >= WALL) continue;
      int near = absolute(x - your_x) + absolute(y - your_y) < 2;
      int gap = DOOR_GAP[y][x] & 31;
      gap += near ? ticks : -ticks;
      DOOR_GAP[y][x] = (DOOR_GAP[y][x] & SEEN) | clamp(gap, 0, 16);
    }
  }
}

// The autopilot heads for the square two steps nearer the stairs. Returns key bits, like a player.
int autopilot_keys(void) {
  int square = (eye_y >> 16) * MAP_SIZE + (eye_x >> 16);
  int goal = square;
  for (int step = 0; step < 2; step++) {
    int from = goal;
    for (int side = 0; side < 4; side++) {
      int next = from + (side == 0 ? 1 : side == 1 ? -1 : side == 2 ? MAP_SIZE : -MAP_SIZE);
      if (STAIRS_WAY[0][next] < STAIRS_WAY[0][goal]) goal = next;
    }
  }
  int goal_y = goal / MAP_SIZE;
  int goal_x = goal - goal_y * MAP_SIZE;
  if (STAIRS_WAY[0][goal] == 0) {
    goal_x = stairs_x;
    goal_y = stairs_y;
  }
  int away_x = (goal_x * 65536 + 32768 - eye_x) >> 8, away_y = (goal_y * 65536 + 32768 - eye_y) >> 8;
  int ahead = away_x * (look_x >> 6) + away_y * (look_y >> 6);
  int aside = away_y * (look_x >> 6) - away_x * (look_y >> 6);
  int keys = ahead > 0 && absolute(aside) < ahead ? KEY_UP : 0;
  if (absolute(aside) * 12 > ahead) keys |= aside > 0 ? KEY_RIGHT : KEY_LEFT;
  return keys;
}

int turn_speed, walk_speed;  // eased, so that starting and stopping feel like weight

int ease(int speed, int target, int amount) {
  if (absolute(target - speed) <= amount) return target;
  return speed + (target > speed ? amount : -amount);
}

void move_you(int keys, int ticks) {
  int turn = keys & KEY_LEFT ? -1 : keys & KEY_RIGHT ? 1 : 0;
  int step = keys & KEY_UP ? 1 : keys & KEY_DOWN ? -1 : 0;
  int strafe = keys & KEY_A ? turn : 0;
  if (strafe) turn = 0;
  turn_speed = ease(turn_speed, turn * 34, ticks * 5);
  walk_speed = ease(walk_speed, step * 2600, ticks * 300);
  eye_angle += turn_speed * ticks;
  look_x = cosine(eye_angle);
  look_y = sine(eye_angle);
  int distance = walk_speed * ticks, sideways = strafe * 2000 * ticks;
  walk((look_x * (distance >> 4) - look_y * (sideways >> 4)) >> 10, (look_y * (distance >> 4) + look_x * (sideways >> 4)) >> 10);
}

int at_stairs(void) {
  int away_x = absolute(stairs_x * 65536 + 32768 - eye_x), away_y = absolute(stairs_y * 65536 + 32768 - eye_y);
  return away_x + away_y < 64000;
}

void take_gems(void) {
  for (int i = 0; i < GEMS; i++) {
    struct gem *gem = &gems[i];
    if (gem->taken || absolute(gem->x - eye_x) + absolute(gem->y - eye_y) > 40000) continue;
    gem->taken = 1;
    gems_found++;
    draw_gem_count();
  }
}

// Between floors you fall down the shaft, past the name of the next one.
void fall_to_floor(void) {
  int theme = depth_level % THEMES;
  const int *colors = theme_colors[theme];
  set_brightness(0);
  set_shared_colors();
  set_ramp(8, 7, 0xFFFFFF, colors[3]);
  set_shaft_colors(colors[0], colors[1], colors[4]);
  draw_shaft();
  int x = 80 - (text_width(theme_names[theme]) * 3 >> 1);
  draw_panel(20, 42, 120, 36);
  draw_centered(80, 48, "DEPTH", LABEL);
  draw_large_text(x, 57, theme_names[theme], 2, 8, 1);
  fade_in();
  for (int time = 0; time < 70 && !quit; time++) {
    next_frame();
    fall_down_shaft();
  }
  fade_out();
  make_floor();
  make_textures(theme);
  set_deep_palette(theme);
  gems_found = turn_speed = walk_speed = 0;
  draw_instruments();
  draw_view();
  fade_in();
}

void run_deep(void) {
  prepare_tables();
  depth_level = 0;
  autopilot = 1;
  idle_ticks = 0;
  fall_to_floor();
  while (!quit) {
    int ticks = next_frame();
    if (keys_held & ~KEY_START) autopilot = 0;
    if (idle_ticks > 900) autopilot = 1;
    if (ticks > 6) ticks = 6;
    move_you(autopilot ? autopilot_keys() : keys_held, ticks);
    slide_doors(ticks);
    take_gems();
    draw_view();
    draw_you();
    draw_pilot();
    if (!at_stairs()) continue;
    fade_out();
    depth_level++;
    fall_to_floor();
  }
}
