import {
  buildBoardJql,
  BOARD_QUERY_POLICY,
} from "./jira-board-query-policy";

describe("flow board query policy", () => {
  it("requests only the fields and expansion required by flow processing", () => {
    expect(BOARD_QUERY_POLICY).toEqual({
      pageSize: 100,
      fields: ["summary", "issuetype", "status", "created", "resolutiondate"],
      expand: ["changelog"],
    });
  });

  it("builds the common board filter for the requested analysis period", () => {
    expect(buildBoardJql(30)).toBe(
      "type in standardIssueTypes() and type not in (Epic) and updated>=-30d",
    );
  });
});
