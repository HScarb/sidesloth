// What a good extraction of each fixture must contain (points, spread over the
// start, middle and end of the article, including tables, lists and code) and
// what it must leave out (navigation, sidebars, ads, comments, footers).
export type ExtractCase = { fixture: string; points: string[]; noise: string[] };

export const CASES: ExtractCase[] = [
  {
    fixture: "zh-long-article",
    points: [
      "常住人口约四万八千人",
      "项目总预算为六百八十万元",
      "白蚁",
      "《青石乡水利工程纪要》",
      "老照片认亲",
      "银发数字课堂",
      "61,500",
      "勒索软件",
      "每新增一册借阅的成本约为七十八元",
      "总体满意度为百分之九十一",
      "约为一百一十万元",
      "2026年10月：项目通过验收",
      "原来还有人记得",
    ],
    noise: ["热门文章", "江南水乡三日游", "版权所有", "水乡人", "会员登录", "分享到", "首页"],
  },
  {
    fixture: "zh-short-news",
    points: [
      "运河夜航1号线",
      "线路全长11.6公里",
      "每30分钟一班",
      "65周岁以上老人凭证免费",
      "纯电动船",
      "江城交通",
    ],
    noise: [
      "24小时排行",
      "年终家电节",
      "终于有夜航了",
      "相关阅读",
      "违法和不良信息举报电话",
      "滚动快讯",
      "下载客户端",
    ],
  },
  {
    fixture: "en-mdn-using-fetch",
    points: [
      "Making a request",
      "Setting the method",
      "Including credentials",
      "Canceling a request",
      "Checking response status",
      "Processing a text file line by line",
      "Locked and disturbed streams",
      "AbortController",
    ],
    noise: [
      "Skip to main content",
      "Mozilla careers",
      "Website Privacy Notice",
      "Responsive images",
      "MDN Discord",
    ],
  },
  {
    fixture: "en-mdn-html-elements",
    points: [
      "Represents the root (top-level element) of an HTML document",
      "Specifies the base URL to use for all relative URLs in a document",
      "Content sectioning",
      "Inline text semantics",
      "Table content",
      "Interactive elements",
      "Obsolete and deprecated elements",
    ],
    noise: [
      "Skip to main content",
      "Mozilla careers",
      "Website Privacy Notice",
      "Responsive images",
      "MDN Discord",
    ],
  },
  {
    fixture: "en-mdn-array",
    points: [
      "Array indices",
      "Copying methods and mutating methods",
      "Iterative methods",
      "Generic array methods",
      "Static methods",
      "Remove multiple items by index",
      "Creating a two-dimensional array",
      "Using an array to tabulate a set of values",
    ],
    noise: [
      "Skip to main content",
      "Mozilla careers",
      "Website Privacy Notice",
      "Responsive images",
      "MDN Discord",
    ],
  },
];

const squash = (text: string) => text.replace(/[\s`*]+/g, "").toLowerCase();

export function score(text: string, entry: ExtractCase) {
  const haystack = squash(text);
  return {
    missed: entry.points.filter((point) => !haystack.includes(squash(point))),
    noise: entry.noise.filter((marker) => haystack.includes(squash(marker))),
  };
}
