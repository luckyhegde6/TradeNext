/* @jest-environment node */

jest.mock("@/lib/logger", () => ({
  __esModule: true,
  default: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

jest.mock("@/lib/services/userService", () => ({
  getAllUsers: jest.fn(),
  getPaginatedUsers: jest.fn(),
}));

import { GET } from "@/app/api/users/route";
import { getAllUsers, getPaginatedUsers } from "@/lib/services/userService";

const mockGetAllUsers = jest.mocked(getAllUsers);
const mockGetPaginatedUsers = jest.mocked(getPaginatedUsers);

const BASE_URL = "http://localhost/api/users";

function makeRequest(query = ""): Request {
  return new Request(query ? BASE_URL + "?" + query : BASE_URL);
}

describe("GET /api/users", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetAllUsers.mockResolvedValue([]);
    mockGetPaginatedUsers.mockResolvedValue({ users: [], total: 0, totalPages: 0 });
  });

  it("returns all users when no query params are provided", async () => {
    const res = await GET(makeRequest());

    expect(res.status).toBe(200);
    expect(mockGetAllUsers).toHaveBeenCalledTimes(1);
    expect(mockGetPaginatedUsers).not.toHaveBeenCalled();
    expect(await res.json()).toEqual({ users: [] });
  });

  it("returns paginated users for paginate=true&page=1&limit=1", async () => {
    mockGetPaginatedUsers.mockResolvedValueOnce({ users: [], total: 1, totalPages: 1 });

    const res = await GET(makeRequest("paginate=true&page=1&limit=1"));

    expect(res.status).toBe(200);
    expect(mockGetPaginatedUsers).toHaveBeenCalledWith(1, 1);
    expect(mockGetAllUsers).not.toHaveBeenCalled();
    expect(await res.json()).toEqual({ users: [], total: 1, totalPages: 1 });
  });

  it("applies paginated defaults for paginate=true", async () => {
    mockGetPaginatedUsers.mockResolvedValueOnce({ users: [], total: 41, totalPages: 3 });

    const res = await GET(makeRequest("paginate=true"));

    expect(res.status).toBe(200);
    expect(mockGetPaginatedUsers).toHaveBeenCalledWith(1, 20);
    expect(await res.json()).toMatchObject({ users: [], total: 41, totalPages: 3 });
  });

  it("accepts page", async () => {
    const res = await GET(makeRequest("page=1"));

    expect(res.status).toBe(200);
    expect(mockGetAllUsers).toHaveBeenCalledTimes(1);
    expect(mockGetPaginatedUsers).not.toHaveBeenCalled();
  });

  it("accepts limit", async () => {
    const res = await GET(makeRequest("limit=1"));

    expect(res.status).toBe(200);
    expect(mockGetAllUsers).toHaveBeenCalledTimes(1);
    expect(mockGetPaginatedUsers).not.toHaveBeenCalled();
  });

  it("accepts page and limit", async () => {
    const res = await GET(makeRequest("page=1&limit=1"));

    expect(res.status).toBe(200);
    expect(mockGetAllUsers).toHaveBeenCalledTimes(1);
    expect(mockGetPaginatedUsers).not.toHaveBeenCalled();
  });

  it("accepts paginate=false", async () => {
    const res = await GET(makeRequest("paginate=false"));

    expect(res.status).toBe(200);
    expect(mockGetAllUsers).toHaveBeenCalledTimes(1);
    expect(mockGetPaginatedUsers).not.toHaveBeenCalled();
    expect(await res.json()).toEqual({ users: [] });
  });

  it("returns safe invalid-query error when validation fails", async () => {
    const getSpy = jest.spyOn(URLSearchParams.prototype, "get").mockImplementation((name: string) => {
      if (name === "page") return 123 as unknown as string;
      return null;
    });

    try {
      const res = await GET(makeRequest());

      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "Invalid query parameters" });
      expect(mockGetAllUsers).not.toHaveBeenCalled();
      expect(mockGetPaginatedUsers).not.toHaveBeenCalled();
    } finally {
      getSpy.mockRestore();
    }
  });
});
