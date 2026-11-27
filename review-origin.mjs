const markerPattern=/^<!-- local-reviewer(?::[a-f0-9-]{36}:(?:review|inline|reply)|-clean:[a-f0-9]{40}|-author:[a-f0-9]{40}:[^<>\r\n]+) -->[ \t]*$/gim;
const authorOf=item=>item?.user?.login || item?.author?.login;
const sameAccount=(item,login)=>Boolean(login && authorOf(item)?.toLowerCase()===login.toLowerCase());
const marked=body=>typeof body==='string' && body.replace(markerPattern,'')!==body;

export const publicReviewText=body=>String(body || '').replace(markerPattern,'').trim();

export function automatedReviewIds(reviews,login) {
  return new Set(reviews.filter(review=>sameAccount(review,login) && marked(review.body)).map(review=>String(review.id)));
}

export function reviewOrigin(item,login,reviewIds = new Set()) {
  if (!sameAccount(item,login)) return 'other-account';
  if (marked(item.body)) return 'reviewer';
  const reviewId=item.pull_request_review_id ?? item.pullRequestReview?.fullDatabaseId;
  // A reply may refer to the review that owns the root comment.
  if (!item.in_reply_to_id && !item.replyTo && reviewId!=null && reviewIds.has(String(reviewId))) return 'reviewer';
  return 'account-unmarked';
}
