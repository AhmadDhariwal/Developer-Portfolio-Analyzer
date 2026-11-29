import { EMPTY, Observable, defer, expand, map, reduce } from 'rxjs';

interface DirectoryPage<T> {
  items: T[];
  totalPages?: number;
}

export function readPlatformDirectory<T>(
  request: (params: Record<string, string>) => Observable<DirectoryPage<T>>,
  filters: Record<string, string> = {},
): Observable<T[]> {
  const read = (page: number) =>
    request({ ...filters, page: String(page), limit: '100' }).pipe(
      map((response) => ({ ...response, page })),
    );

  return defer(() =>
    read(1).pipe(
      expand(({ page, totalPages }) =>
        page < Math.min(totalPages ?? 1, 10000) ? read(page + 1) : EMPTY,
      ),
      reduce((items, page) => {
        items.push(...page.items);
        return items;
      }, [] as T[]),
    ),
  );
}
