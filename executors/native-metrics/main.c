#include <stdio.h>
#include <string.h>

int main(int argc, char **argv) {
    if (argc != 4) {
        fputs("Expected a metrics file, retry flag, and group.\n", stderr);
        return 1;
    }
    if (strcmp(argv[3], "success") != 0 && strcmp(argv[3], "failure") != 0) return 1;
    FILE *file = fopen(argv[1], "r");
    if (!file) {
        perror("Cannot read metrics input");
        return 1;
    }
    long count = 0;
    double total = 0;
    long value;
    int read_result;
    while ((read_result = fscanf(file, "%ld", &value)) == 1) {
        total += (double)value;
        ++count;
    }
    int invalid = ferror(file) || read_result != EOF;
    fclose(file);
    if (invalid) {
        fputs("Expected one number per record.\n", stderr);
        return 1;
    }
    printf("{\"type\":\"result\",\"status\":\"succeeded\",\"outputs\":"
           "{\"count\":%ld,\"averageMs\":%.12g,\"retry\":%s,\"group\":\"%s\"}}\n",
           count, count ? total / count : 0, strcmp(argv[2], "true") == 0 ? "true" : "false", argv[3]);
    return 0;
}
